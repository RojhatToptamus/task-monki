import { forwardRef, useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import type { AgentExecutionSettings, AgentModel } from '../../../shared/contracts';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import type { AttachmentDraftSnapshot } from '../../../shared/attachments';
import { CHAT_MESSAGE_MAX_LENGTH, isAgentCommand, type ChatDelivery, type ChatReference } from '../../../shared/chat';
import { selectModel } from '../../model/agentExecutionSettings';
import { accessChoices, withModel, type AgentCatalog, type ModelLimits } from '../../model/chat/chatAgents';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { AttachmentChip } from '../AttachmentChip';
import { pastedTextName } from '../../model/attachmentWords';
import { SendControl } from '../SendControl';
import { SUBMIT_SHORTCUT, Tooltip } from '../Tooltip';
import { useTaskAttachments, type UseTaskAttachmentsOptions } from '../useTaskAttachments';
import type { ChatHost } from './chatHost';
import { ModelMenu } from '../ModelMenu';
import { SuggestMenu, suggestWord, type SuggestMenuHandle, type SuggestWord } from './SuggestMenu';

/** Longer pasted text becomes a file of the message, so the field stays readable. */
const PASTE_AS_FILE = 3_000;

export interface FieldMessage {
  text: string;
  delivery: ChatDelivery;
  stopFirst: boolean;
  attachmentDraftId?: string;
  references: ChatReference[];
}

/** Not every agent can do the Preview's work. */
export const PREVIEW_LIMITS: ModelLimits = {
  agent: (runtime) => {
    const support = projectAgentExecutionSupport(runtime.preflight.capabilities, 'PREVIEW_AGENT');
    return support.supported ? undefined : support.reason;
  }
};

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
  /** Why nothing can be sent now. */
  away?: string;
  label: string;
  placeholder: string;
  settings: AgentExecutionSettings & { runtimeId: string };
  onSettings(settings: AgentExecutionSettings): void;
  /** False where the host answers with its own choice of agent. */
  picksAgent?: boolean;
  /** Which agents and models can do what this chat is for, where not every one can. */
  limits?: ModelLimits;
  draftFiles?: AttachmentDraftSnapshot;
  /** Its words and files belong to an old message that is changed, not to the chat's draft. */
  apart?: boolean;
  /** The agent works, so the button stops it while the field is empty. */
  working: boolean;
  /** The agent works and takes messages, so there is a choice of when. */
  choosesWhen: boolean;
  /** How much of the model's context the chat fills, in percent. */
  fills?: number;
  agent: string;
  withAccess: boolean;
  withEffort?: boolean;
  /** Controls of the place the field stands in: the repository of a new chat, Cancel while going back. */
  before?: ReactNode;
  after?: ReactNode;
  /** Above the words, such as what the message refers to. */
  top?: ReactNode;
  /** Opens a place to choose files from in place of the file dialog. */
  onAdd?: { label: string; onOpen(): void };
  /** False where files come by paste and drop alone. */
  offersFiles?: boolean;
  autoFocus?: boolean;
  /** The model that takes the files, where the field has no choice of one. */
  fileModel?: AgentModel;
  /** The words sent last, which the arrow up brings back into an empty field. */
  lastWords?: string;
  onSend(message: FieldMessage): Promise<void>;
  onStop(): void;
  /** A command of the app's own, such as /clear. */
  onOwnCommand?(name: string): void;
}

/**
 * Where a person writes. It takes words in every state: what the agent does now decides only when
 * they go out, which the button's menu says. Its button is an arrow, or a square that stops the agent.
 */
export const ChatField = forwardRef<ChatFieldHandle, ChatFieldProps>(function ChatField(props, ref) {
  const { host, chatId, settings } = props;
  const draft = host.draft(chatId);
  const text = draft.text;
  const [models, setModels] = useState(false);
  const [references, setReferences] = useState<ChatReference[]>([]);
  const [word, setWord] = useState<SuggestWord>();
  const [option, setOption] = useState<string>();
  const [emptyMenu, setEmptyMenu] = useState(true);
  const [error, setError] = useState<string>();
  const area = useRef<HTMLTextAreaElement>(null);
  const suggestions = useRef<SuggestMenuHandle>(null);
  const menuId = useId();
  const errorId = useId();
  const catalog: AgentCatalog | undefined = host.agents;
  const files = useTaskAttachments(fileOptions(host, chatId, Boolean(props.apart), props.draftFiles, props.fileModel ?? (catalog ? selectModel([...catalog.models], settings.model, settings.runtimeId, settings.modelProvider) : undefined)));
  const hasFiles = files.items.length > 0;
  const has = Boolean(text.trim()) || hasFiles;
  const can = has && !props.away && Boolean(host.writing) && !files.busy && !files.hasErrors && !files.modelError;
  const access = catalog && props.withAccess ? accessChoices(catalog, settings) : [];
  const write = useCallback((next: string) => host.onDraft(chatId, next), [host, chatId]);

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

  /** The message whose files are on their way to the host: one written meanwhile goes after it, without them. */
  const leaving = useRef<Promise<void> | undefined>(undefined);
  /** Enter came while a file was still being read: the message goes with it once it is. */
  const wanted = useRef<Sending | undefined>(undefined);
  const send = (how: Sending = {}) => {
    if (leaving.current) {
      if (text.trim() && !props.away) void sendNow(how, leaving.current);
      return;
    }
    if (has && files.busy && !props.away) {
      wanted.current = how;
      return;
    }
    if (!can) return;
    const work = sendNow(how);
    if (!hasFiles) return;
    leaving.current = work.finally(() => { leaving.current = undefined; });
  };
  const { busy } = files;
  const sendWanted = useEffectEvent(() => {
    const how = wanted.current;
    wanted.current = undefined;
    if (how) send(how);
  });
  useEffect(() => { if (!busy) sendWanted(); }, [busy]);
  const sendNow = async (how: Sending, after?: Promise<void>) => {
    const withFiles = hasFiles && !after;
    const words = text;
    const kept = references.filter((reference) => words.includes(reference.kind === 'FILE' ? reference.path : reference.kind === 'CHAT' ? reference.title : String(reference.number)));
    const clientIds = files.items.map((item) => item.clientId);
    setWord(undefined);
    setError(undefined);
    // The field empties at once, so what is written from now on is the next message.
    write('');
    setReferences([]);
    try {
      await after;
      // The one staging that also keeps them with the draft, so a quick Enter makes no second copy.
      const attachmentDraftId = withFiles ? await files.flushDraft() : undefined;
      // The host deletes its own copy of the draft with the message it stores.
      await props.onSend({
        text: words, delivery: how.delivery ?? 'NEXT_STEP', stopFirst: how.stopFirst ?? false, references: kept,
        ...(attachmentDraftId ? { attachmentDraftId } : {})
      });
      if (attachmentDraftId) await files.finishAdoption({ draftId: attachmentDraftId, clientIds });
    } catch (caught) {
      // Not stored: the words come back to where they were written, before any written since.
      const since = host.draft(chatId).text;
      write(since.trim() ? `${words}\n\n${since}` : words);
      setReferences((known) => [...kept, ...known]);
      if (withFiles) await files.markCreateFailed(true).catch(() => undefined);
      setError(caught instanceof Error ? caught.message : String(caught));
      requestAnimationFrame(() => area.current?.focus({ preventScroll: true }));
    }
  };
  const look = () => {
    const field = area.current;
    if (!field || !host.suggest) return;
    setWord(suggestWord(field.value, field.selectionStart));
  };
  const afterTurn = `When ${props.agent} is done`;
  const when: ActionMenuItem[] = [
    { id: 'now', label: 'Send now', shortcut: '↵', disabled: isAgentCommand(text) || hasFiles, disabledReason: `Commands and files go ${afterTurn.toLowerCase()}`, onSelect: () => send() },
    { id: 'after', label: afterTurn, shortcut: SUBMIT_SHORTCUT, onSelect: () => send({ delivery: 'AFTER_TURN' }) },
    { id: 'stop', label: 'Stop and send', onSelect: () => send({ stopFirst: true }) }
  ];
  // Enter takes the command under the highlight then, and sends nothing.
  const choosing = word?.kind === '/' && !emptyMenu;
  const problem = error ?? files.overflowError ?? files.modelError ?? files.draftError ?? draft.error;
  return (
    <div className="tm-chat-field" data-dragging={files.isDragging || undefined}
      onDragEnter={files.dragEnter} onDragOver={files.dragOver} onDragLeave={files.dragLeave} onDrop={files.drop}>
      {word && host.suggest ? (
        <SuggestMenu ref={suggestions} id={menuId} word={word} chatId={chatId} suggest={host.suggest} onActive={setOption} onEmpty={setEmptyMenu}
          onChoose={(insert, at, chosen) => {
            setWord(undefined);
            if (chosen.own && props.onOwnCommand) {
              write('');
              props.onOwnCommand(chosen.own);
              return;
            }
            const next = `${text.slice(0, at.start)}${insert}${text.slice(at.end)}`;
            write(next);
            if (chosen.reference) setReferences((known) => [...known, chosen.reference!]);
            const caret = at.start + insert.length;
            requestAnimationFrame(() => {
              area.current?.focus({ preventScroll: true });
              area.current?.setSelectionRange(caret, caret);
            });
          }} />
      ) : null}
      {props.top}
      {hasFiles ? (
        <ul className="task-attachments" aria-label="Files of this message">
          {files.items.map((item) => <AttachmentChip key={item.clientId} item={item} disabled={files.removeBlocked} onRemove={() => void files.remove(item.clientId)} {...(host.onFileShown ? { onPreviewOpenChange: host.onFileShown } : {})} />)}
        </ul>
      ) : null}
      <textarea ref={area} rows={1} autoFocus={props.autoFocus} value={text} aria-label={props.label} placeholder={props.placeholder} spellCheck maxLength={CHAT_MESSAGE_MAX_LENGTH}
        {...(word && !emptyMenu ? { role: 'combobox', 'aria-expanded': true, 'aria-controls': menuId, 'aria-autocomplete': 'list' as const, 'aria-activedescendant': option } : {})}
        aria-describedby={problem ? errorId : undefined}
        onFocus={() => host.writing?.warm?.()}
        onChange={(event) => { write(event.target.value); look(); }}
        onSelect={look}
        onBlur={() => setWord(undefined)}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text/plain');
          if (host.writing?.files && pasted.length > PASTE_AS_FILE && !event.clipboardData.files.length) {
            event.preventDefault();
            void addText(files, pasted);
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
      <div className="tm-chat-tools">
        {host.writing?.files ? <>
          <input ref={files.inputRef} className="task-attachment-input" type="file" multiple tabIndex={-1} aria-hidden="true" onChange={files.selectFiles} />
          {props.offersFiles === false ? null : <Tooltip label={props.onAdd?.label ?? 'Add files'} side="top">
            <button type="button" className="tm-iconbtn" aria-label={props.onAdd?.label ?? 'Add files'} disabled={files.interactionBlocked} onClick={() => (props.onAdd ? props.onAdd.onOpen() : files.inputRef.current?.click())}><Icon name="plus" /></button>
          </Tooltip>}
        </> : null}
        {props.before}
        {host.agents && props.picksAgent !== false ? <ModelMenu agents={host.agents} value={settings} open={models} onOpenChange={setModels} {...(props.limits ? { limits: props.limits } : {})}
          onChange={(choice) => props.onSettings(withModel(host.agents!, settings, choice))} {...(props.withEffort === false ? {} : { onEffort: (reasoningEffort: string) => props.onSettings({ ...settings, reasoningEffort }) })}
          {...(props.fills !== undefined ? { note: `This chat fills ${props.fills}% of the model’s context` } : {})} /> : null}
        {access.length > 1 ? (
          <ActionMenu look="chip" selection="single" align="start" label={`Access: ${access.find((choice) => choice.selected)?.label ?? 'own'}`}
            trigger={access.find((choice) => choice.selected)?.label ?? 'Own access'}
            items={access.map((choice) => ({ id: choice.key, label: choice.label, pressed: choice.selected, onSelect: () => props.onSettings({ ...settings, ...choice.settings }) }))} />
        ) : null}
        <span className="tm-chat-tools__space" />
        {props.after}
        {props.choosesWhen && has ? (
          <ActionMenu className="tm-chat-when" look="icon-sm" label="When to send" tooltip="When to send" trigger={<Icon name="chevron-down" />} items={when} />
        ) : null}
        <SendControl state={!has && props.working ? 'stop' : 'send'} label="Send" shortcut="↵" stopShortcut="Esc Esc" disabled={choosing || (!can && (has || !props.working))}
          onStop={() => { props.onStop(); area.current?.focus({ preventScroll: true }); }}
          onSend={(event) => {
            send(event.metaKey || event.ctrlKey ? { delivery: 'AFTER_TURN' } : {});
            area.current?.focus({ preventScroll: true });
          }} />
      </div>
      {problem ? <p id={errorId} className="tm-chat-field__error" role="alert">{problem}</p> : null}
      {props.away && has ? <p className="tm-chat-field__note">{props.away}</p> : null}
    </div>
  );
});

function fileOptions(host: ChatHost, chatId: string, apart: boolean, initialDraft: AttachmentDraftSnapshot | undefined, model: AgentModel | undefined): UseTaskAttachmentsOptions {
  const files = host.writing?.files;
  if (!files) return { enabled: false, blocked: false };
  return {
    enabled: !host.away, blocked: false, ...(model ? { model } : {}), ...(initialDraft ? { initialDraft } : {}), preserveDraftOnClose: true,
    onStageBatch: files.onStageBatch, onDiscard: files.onDiscard,
    ...(files.readClipboardImage ? { onReadClipboardImage: files.readClipboardImage } : {}),
    onReadDraftAttachment: (attachmentId) => files.readDraft(attachmentId, initialDraft?.id),
    ...(apart ? {} : { onPersistDraft: (draftId: string | undefined) => host.update({ chatId, draftAttachmentId: draftId ?? null }) })
  };
}

/** Long pasted text as a file of the message, through the same way as a chosen file. */
async function addText(files: ReturnType<typeof useTaskAttachments>, text: string): Promise<void> {
  const transfer = new DataTransfer();
  transfer.items.add(new File([text], pastedTextName(text), { type: 'text/plain' }));
  const input = files.inputRef.current;
  if (!input) return;
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
