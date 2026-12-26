import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Icon } from '../Icon';
import type { AskSubject } from '../../../shared/chat';
import type { ChatRecords } from '../../model/chat/chatThread';
import { chatTitleFrom, isTurnUnderWay } from '../../../shared/chat';
import { askSubjectLabel, type AskSubjectNames } from '../../model/sideQuestions';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { useDialogFocusBoundary } from '../dialogFocus';
import { ExpandToggle, isExpandShortcut } from '../ExpandToggle';
import { useSideSheetExpansion } from '../TaskSidePanel';
import { Tooltip } from '../Tooltip';
import type { ChatHost } from './chatHost';
import { ChatView, type ChatViewHandle } from './ChatView';
import { useChatStep } from './useChatStep';

/** A task's side chats, the newest first, with a new one and the end of the one that shows. */
export function sideChatItems({ detail, host, chatId, onChat, act }: {
  detail: ChatRecords; host: ChatHost; chatId?: string; onChat(chatId?: string): void; act: ReturnType<typeof useChatStep>;
}): ActionMenuItem[] {
  const sides = sideChats(detail);
  const shown = sides.find((side) => side.id === chatId);
  const working = (id: string) => detail.runs.some((run) => run.chatId === id && isTurnUnderWay(run.status));
  return [
    ...sides.map((side) => ({
      id: side.id, label: side.title ?? (side.draft ? chatTitleFrom(side.draft) : 'Side chat'), pressed: side.id === chatId, ...(working(side.id) ? { meta: 'Works' } : {}), onSelect: () => onChat(side.id)
    })),
    { id: 'new', label: 'New side chat', separated: true, onSelect: () => onChat() },
    ...(shown ? [{
      id: 'delete', label: 'Delete this side chat', danger: true, onSelect: () => {
        onChat(sides.find((side) => side.id !== shown.id)?.id);
        act(host.removeChat(shown.id));
      }
    }] : [])
  ];
}

export function sideChats(detail: Pick<ChatRecords, 'chats'>) {
  return detail.chats.filter((chat) => chat.kind === 'SIDE').sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/**
 * A chat beside the page: it reads and answers with the memory of the main chat and never changes
 * files, so nobody waits for anybody. A task can have several; the head's menu goes between them.
 */
export function SideChat({ detail, host, chatId, kind = 'SIDE', title, bare = false, onChat, onClose, docked, returnFocusRef, focusToken, subject, onSubjectChange, subjectNames, answerStep, above, empty }: {
  detail: ChatRecords;
  host: ChatHost;
  chatId: string;
  kind?: 'SIDE' | 'PREVIEW';
  /** The name of the one chat of its kind, which has no others beside it. */
  title?: string;
  /** The bar over the page names, lists and closes it, so it has no head. */
  bare?: boolean;
  /** Shows another side chat; without an id, a new one. */
  onChat?(chatId?: string): void;
  onClose(): void;
  docked: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Changes when something elsewhere hands the chat a question. */
  focusToken?: number;
  subject?: AskSubject;
  onSubjectChange?(subject: AskSubject | undefined): void;
  subjectNames?: AskSubjectNames;
  answerStep?(answer: string): ReactNode;
  above?: ReactNode;
  empty?: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const view = useRef<ChatViewHandle>(null);
  const act = useChatStep();
  const sheet = useSideSheetExpansion();
  const closeOrCollapse = () => (sheet.expanded ? sheet.setExpanded(false, false) : onClose());
  useDialogFocusBoundary({ dialogRef: root, fallbackReturnFocusRef: returnFocusRef, trapFocus: false, busy: false, onClose: closeOrCollapse, active: !docked });
  useEffect(() => { if (focusToken) view.current?.focus(); }, [focusToken, chatId]);
  const others = sideChats(detail);
  const chat = others.find((candidate) => candidate.id === chatId);
  const name = title ?? chat?.title ?? 'Side chat';
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (sheet.available && isExpandShortcut(event)) {
      event.preventDefault();
      sheet.setExpanded(!sheet.expanded, false);
      return;
    }
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || (!sheet.expanded && !docked)) return;
    event.preventDefault();
    closeOrCollapse();
    if (!sheet.expanded) returnFocusRef?.current?.focus({ preventScroll: true });
  };
  return (
    <aside ref={root} className="tm-side-conversation" aria-label={title ?? 'Side chat'} tabIndex={-1} onKeyDown={onKeyDown}>
      {bare ? null : <header className="tm-side-conversation__head">
        {onChat && others.length ? (
          <ActionMenu look="chip" className="tm-side-conversation__title" align="start" selection="single" label="Side chats"
            trigger={name}
            items={sideChatItems({ detail, host, chatId, onChat, act })} />
        ) : <strong>{name}</strong>}
        <span className="tm-side-conversation__actions">
          {sheet.available ? <ExpandToggle expanded={sheet.expanded} onToggle={(animate) => sheet.setExpanded(!sheet.expanded, animate)} subject="side chat" /> : null}
          <Tooltip label="Close"><button type="button" className="tm-iconbtn" aria-label={`Close ${title ?? 'the side chat'}`} onClick={() => {
            onClose();
            returnFocusRef?.current?.focus({ preventScroll: true });
          }}><Icon name="close" /></button></Tooltip>
        </span>
      </header>}
      <ChatView detail={detail} chatId={chatId} begins={kind} host={host} label={name} handle={view} seen autoFocus={!docked || Boolean(focusToken)}
        {...(subject ? { subject } : {})} onSubjectSent={() => onSubjectChange?.(undefined)} {...(answerStep ? { answerStep } : {})} {...(empty ? { empty } : {})}
        above={<>
          {above}
          {subject && subjectNames ? (
            <p className="tm-ask__subject">
              <span>About {askSubjectLabel(subject, subjectNames)}</span>
              <button type="button" className="tm-iconbtn tm-iconbtn--sm" aria-label="Ask about the whole task" onClick={() => onSubjectChange?.(undefined)}><Icon name="close" size={13} /></button>
            </p>
          ) : null}
        </>} />
    </aside>
  );
}
