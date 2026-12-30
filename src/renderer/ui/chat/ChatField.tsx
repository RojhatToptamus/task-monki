import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentExecutionSettings, AgentModel } from '../../../shared/contracts';
import { CHAT_MESSAGE_MAX_LENGTH, isAgentCommand, type ChatDelivery } from '../../../shared/chat';
import { selectModel } from '../../model/agentExecutionSettings';
import { accessOf, findModel, usageWords, withModel, type AgentCatalog, type ModelLimits } from '../../model/chat/chatAgents';
import { presetRefusal, settingsForExecutionPolicyPreset } from '../../model/agentPermissions';
import { Menu, StillChip, type MenuItem } from '../../parts/Menu';
import { pastedTextName } from '../../model/attachmentWords';
import { Composer, SendControl } from '../../parts/Composer';
import { pieces } from '../../parts/piece';
import { Bone } from '../../parts/Skeleton';
import { SUBMIT_SHORTCUT } from '../../parts/Tooltip';
import { useTaskAttachments, type UseTaskAttachmentsOptions } from '../useTaskAttachments';
import type { ChatHost } from './chatHost';
import { useWriting, type OutgoingMessage, type WritingPlace } from './writing';
import { ModelMenu } from '../ModelMenu';
import { SuggestMenu, suggestWord, type SuggestMenuHandle, type SuggestWord } from './SuggestMenu';
import { TextField } from '../../parts/TextField';

/** Longer pasted text becomes a file of the message, so the field stays readable. */
const PASTE_AS_FILE = 3_000;

export interface FieldMessage extends OutgoingMessage {
  delivery: ChatDelivery;
  stopFirst: boolean;
}

interface Sending { delivery?: ChatDelivery; stopFirst?: boolean }

export interface ChatFieldHandle {
  focus(options?: { atEnd?: boolean }): void;
  /** Puts words into the field and the caret after them. */
  write(text: string, options?: { append?: boolean }): void;
  openModels(): void;
}

export interface ChatFieldProps {
  host: ChatHost;
  chatId: string;
  /** What is written here, which stays when the field goes. */
  place: WritingPlace;
  /** Why nothing can be sent now. */
  away?: string;
  label: string;
  placeholder: string;
  /** It begins a piece of work, and the page has nothing else: the field shows that there is room to describe it. */
  starts?: boolean;
  settings: AgentExecutionSettings & { runtimeId: string };
  onSettings(settings: AgentExecutionSettings): void;
  /** False where the host answers with its own choice of agent. */
  picksAgent?: boolean;
  /** Why an agent or model cannot do what the words are for, said beside it. */
  limits?: ModelLimits;
  /** The agent works, so the button stops it while the field is empty. */
  working: boolean;
  /** The agent works and takes messages, so there is a choice of when. */
  choosesWhen: boolean;
  /** How much of the model's context the chat fills, in percent. */
  fills?: number;
  agent: string;
  /** The bot that the person talks with. */
  who?: string | undefined;
  withAccess: boolean;
  withEffort?: boolean;
  /** Controls of the place the field stands in: the repository of a new chat, Cancel while going back. */
  before?: ReactNode;
  after?: ReactNode;
  /** Above the words, such as what the message refers to. */
  top?: ReactNode;
  /** Opens a place to choose files from in place of the file dialog. */
  onAdd?: { label: string; onOpen(): void };
  /** The chat says above that the limit is used up, so the field does not say it again. */
  saysLimit?: boolean;
  /** False where files come by paste and drop alone. */
  offersFiles?: boolean;
  autoFocus?: boolean;
  /** Nothing can be sent yet, and there is nothing to say about it: what decides is still being read. */
  held?: boolean;
  /** The model that takes the files, where the field has no choice of one. */
  fileModel?: AgentModel;
  /** The words sent last, which the arrow up brings back into an empty field. */
  lastWords?: string;
  /** What else goes with the words, such as what they are about: with something else it is another message. */
  about?: string;
  /** Resolves once the host has the message. */
  onSend(message: FieldMessage): Promise<void>;
  /** The message left the field and is on its way. */
  onLeft?(): void;
  onStop(): void;
  /** A command of the app's own, such as /clear. */
  onOwnCommand?(name: string): void;
}

/**
 * Where a person writes. It takes words in every state: what the agent does now decides only when
 * they go out, which the button's menu says. Its button is an arrow, or a square that stops the agent.
 */
export const ChatField = forwardRef<ChatFieldHandle, ChatFieldProps>(function ChatField(props, ref) {
  const { host, chatId, settings, place } = props;
  const writing = useWriting(place);
  const { text } = writing;
  const [models, setModels] = useState(false);
  const [word, setWord] = useState<SuggestWord>();
  const [option, setOption] = useState<string>();
  const [emptyMenu, setEmptyMenu] = useState(true);
  const area = useRef<HTMLTextAreaElement>(null);
  const suggestions = useRef<SuggestMenuHandle>(null);
  const menuId = useId();
  const errorId = useId();
  const catalog: AgentCatalog | undefined = host.agents;
  const files = useTaskAttachments(fileOptions(host, place, props.fileModel ?? (catalog ? selectModel([...catalog.models], settings.model, settings.runtimeId, settings.modelProvider) : undefined)), writing.files);
  // Words that moved here before the host could keep them.
  useEffect(() => place.settle());
  const hasFiles = files.items.length > 0;
  const has = Boolean(text.trim()) || hasFiles;
  const access = catalog && props.withAccess ? accessOf(catalog, settings) : undefined;
  const model = catalog && findModel(catalog, settings);
  const refusal = presetRefusal(access?.selected, model);
  const can = has && !refusal && !props.held && !props.away && Boolean(host.writing) && !files.hasErrors && !files.modelError;
  const { write } = place;

  // As it shows it takes the focus, but not from a dialog or from words written elsewhere: a page can show only once it is read.
  const takesFocus = useRef(props.autoFocus);
  useLayoutEffect(() => {
    if (takesFocus.current && !document.activeElement?.matches('input, textarea, [contenteditable="true"], [aria-modal="true"] *')) area.current?.focus({ preventScroll: true });
    takesFocus.current = false;
  }, []);

  useImperativeHandle(ref, () => ({
    focus: ({ atEnd } = {}) => {
      area.current?.focus({ preventScroll: true });
      if (atEnd) area.current?.setSelectionRange(area.current.value.length, area.current.value.length);
    },
    write: (next, options) => {
      const whole = options?.append && text.trim() ? `${text.trimEnd()}\n\n${next}` : next;
      write(whole);
      requestAnimationFrame(() => {
        area.current?.focus({ preventScroll: true });
        area.current?.setSelectionRange(whole.length, whole.length);
        if (area.current) area.current.scrollTop = area.current.scrollHeight;
      });
    },
    openModels: () => setModels(true)
  }));

  const send = (how: Sending = {}) => {
    if (!can) return;
    setWord(undefined);
    // A file that is still being read goes with the message once it is.
    void place.send((message) => props.onSend({ ...message, delivery: how.delivery ?? 'NEXT_STEP', stopFirst: how.stopFirst ?? false }), props.about).then((stored) => {
      if (!stored) requestAnimationFrame(() => area.current?.focus({ preventScroll: true }));
    });
    props.onLeft?.();
  };
  const look = () => {
    const field = area.current;
    if (!field || !host.suggest) return;
    const next = suggestWord(field.value, field.selectionStart);
    setWord((shown) => (shown && next && shown.kind === next.kind && shown.query === next.query && shown.start === next.start ? shown : next));
  };
  const afterTurn = `When ${props.who ?? props.agent} is done`;
  const when: MenuItem[] = [
    { id: 'now', label: 'Send now', shortcut: '↵', disabled: isAgentCommand(text) || hasFiles, disabledReason: `Commands and files go ${afterTurn.toLowerCase()}`, onSelect: () => send() },
    { id: 'after', label: afterTurn, shortcut: SUBMIT_SHORTCUT, onSelect: () => send({ delivery: 'AFTER_TURN' }) },
    { id: 'stop', label: 'Stop and send', onSelect: () => send({ stopFirst: true }) }
  ];
  // Enter takes the command under the highlight then, and sends nothing.
  const choosing = word?.kind === '/' && !emptyMenu;
  // One line is its rest. What it grows beyond that lies over the end of the chat, which stays where it is (Thread). It is measured as the
  // words are drawn: a moment later the chat would have followed.
  const line = !props.starts;
  const grow = useCallback(() => {
    const field = area.current;
    const thread = field?.closest<HTMLElement>(pieces('chat'));
    if (!field || !thread) return;
    const rest = Number.parseFloat(getComputedStyle(field).minHeight);
    const grown = line && rest ? Math.max(0, Math.round(field.offsetHeight - rest)) : 0;
    if (grown) thread.style.setProperty('--p-grown', `${grown}px`);
    else thread.style.removeProperty('--p-grown');
  }, [line]);
  useLayoutEffect(grow, [grow, text]);
  // In another width its lines break elsewhere.
  useEffect(() => {
    const field = area.current;
    if (!field || typeof ResizeObserver === 'undefined') return undefined;
    const thread = field.closest<HTMLElement>(pieces('chat'));
    const observer = new ResizeObserver(grow);
    observer.observe(field);
    return () => { observer.disconnect(); thread?.style.removeProperty('--p-grown'); };
  }, [grow]);
  const problem = writing.error ?? files.overflowError ?? files.modelError ?? files.draftError;
  return (
    <Composer message line={line} attachments={files} canAdd={Boolean(host.writing?.files) && props.offersFiles !== false} attachmentLabel="Files of this message"
      {...(props.onAdd ? { addButtonLabel: props.onAdd.label, onAddButtonClick: props.onAdd.onOpen } : {})} {...(host.onFileShown ? { onPreviewOpenChange: host.onFileShown } : {})}
      over={word && host.suggest ? (
        <SuggestMenu ref={suggestions} id={menuId} word={word} chatId={chatId} suggest={host.suggest} onActive={setOption} onEmpty={setEmptyMenu}
          onChoose={(insert, at, chosen) => {
            setWord(undefined);
            if (chosen.own && props.onOwnCommand) {
              // The command goes; what is written after it stays.
              write(`${text.slice(0, at.start)}${text.slice(at.end)}`.trimStart());
              props.onOwnCommand(chosen.own);
              return;
            }
            const next = `${text.slice(0, at.start)}${insert}${text.slice(at.end)}`;
            write(next);
            if (chosen.reference) place.refer([...place.read().references, chosen.reference]);
            const caret = at.start + insert.length;
            requestAnimationFrame(() => {
              area.current?.focus({ preventScroll: true });
              area.current?.setSelectionRange(caret, caret);
            });
          }} />
      ) : null}
      top={props.top} error={problem} errorId={errorId} note={props.away && has ? props.away : refusal ?? (catalog && !props.saysLimit && props.picksAgent !== false ? usageWords(catalog, settings) : undefined) ?? null}
      toolbarStart={<>
        {props.before}
        {host.agentsReading && props.picksAgent !== false ? <StillChip><Bone size="short" /></StillChip> : null}
        {host.agents && props.picksAgent !== false ? <ModelMenu agents={host.agents} value={settings} open={models} onOpenChange={setModels} {...(props.limits ? { limits: props.limits } : {})}
          onChange={(choice) => props.onSettings(withModel(host.agents!, settings, choice))} {...(props.withEffort === false ? {} : { onEffort: (reasoningEffort: string) => props.onSettings({ ...settings, reasoningEffort }) })}
          access={access && { ...access, onChange: (preset) => props.onSettings({ ...settings, ...settingsForExecutionPolicyPreset(preset) }) }}
          {...(props.fills !== undefined ? { note: `This chat fills ${props.fills}% of the model’s context` } : {})} /> : null}
      </>}
      toolbarAction={<>
        {props.after}
        {props.choosesWhen && has ? <Menu label="When to send" tooltip="When to send" icon="chevron-down" items={when} /> : null}
        <SendControl state={!has && props.working ? 'stop' : 'send'} label="Send" shortcut="↵" stopShortcut="Esc Esc" disabled={choosing || (!can && (has || !props.working))}
          onStop={() => { props.onStop(); area.current?.focus({ preventScroll: true }); }}
          onSend={(event) => {
            send(event.metaKey || event.ctrlKey ? { delivery: 'AFTER_TURN' } : {});
            area.current?.focus({ preventScroll: true });
          }} />
      </>}>
      <TextField ref={area} lines={props.starts ? 4 : 1} value={text} label={props.label} placeholder={props.placeholder} spellCheck maxLength={CHAT_MESSAGE_MAX_LENGTH}
        {...(word && !emptyMenu ? { role: 'combobox', 'aria-expanded': true, 'aria-controls': menuId, 'aria-autocomplete': 'list' as const, 'aria-activedescendant': option } : {})}
        describedBy={problem ? errorId : undefined}
        onFocus={() => host.writing?.warm?.()}
        onChange={(next) => { write(next); look(); }}
        onSelect={look}
        onBlur={() => setWord(undefined)}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text/plain');
          if (host.writing?.files && pasted.length > PASTE_AS_FILE && !event.clipboardData.files.length) {
            event.preventDefault();
            writing.files.add([new File([pasted], pastedTextName(pasted), { type: 'text/plain' })]);
            return;
          }
          files.paste(event);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (word && !emptyMenu && suggestions.current?.key(event)) return;
          if (event.key === 'Escape' && word && !emptyMenu) {
            event.stopPropagation();
            setWord(undefined);
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            send(event.metaKey || event.ctrlKey ? { delivery: 'AFTER_TURN' } : {});
          } else if (event.key === 'ArrowUp' && !text && props.lastWords) {
            event.preventDefault();
            write(props.lastWords);
          }
        }} />
    </Composer>
  );
});

function fileOptions(host: ChatHost, place: WritingPlace, model: AgentModel | undefined): UseTaskAttachmentsOptions {
  const files = host.writing?.files;
  if (!files) return { enabled: false, blocked: false };
  const { keptFiles } = place;
  return {
    enabled: !host.away, blocked: false, ...(model ? { model } : {}), ...(keptFiles ? { initialDraft: keptFiles } : {}),
    onStageBatch: files.onStageBatch, onDiscard: files.onDiscard,
    ...(files.readClipboardImage ? { onReadClipboardImage: files.readClipboardImage } : {}),
    onReadDraftAttachment: files.readDraft
  };
}
