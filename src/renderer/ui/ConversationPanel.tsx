import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Conversation, useConversationScroll } from './Conversation';
import { useDialogFocusBoundary } from './dialogFocus';
import { ExpandToggle, isExpandShortcut } from './ExpandToggle';
import { useSideSheetExpansion } from './TaskSidePanel';
import { SendControl } from './SendControl';
import { Tooltip } from './Tooltip';
import { AgentMark } from './UiIcons';

export interface ConversationPanelComposer {
  placeholder: string;
  /** One line beside the send control: what sending does, or why it is unavailable. */
  hint: string;
  /** Nothing can be sent now; the field still takes typing and the hint says why (DESIGN.md 6.5). */
  held?: boolean;
  /** What the send control does: "Send" now, "Queue" behind the current response. */
  sendLabel?: string;
  /** The unsent text, owned by the caller so it survives closing the panel. */
  draft: string;
  onDraftChange(text: string): void;
  /**
   * Takes the sent text, which the field gives up at once: the caller shows it in the thread and
   * delivers it (`useOutbox`), and `sending` holds the control while a delivery is under way.
   */
  onSubmit(text: string): void;
  sending?: boolean;
  /** The work can be stopped: where nothing can be sent now, the send control is Stop. */
  stop?: { stopping: boolean; held?: boolean; onStop(): void };
  /** A strip above the field, such as the queue or an editing notice. */
  above?: ReactNode;
}

/**
 * A conversation beside a working surface: a 48px head, the shared conversation log, and the
 * shared composer. As an overlay it takes focus and Escape closes it from anywhere; docked
 * beside the surface it is part of the page, so it takes focus only when asked and Escape
 * closes it only from inside. In a side sheet its head can expand it over the page, and
 * Escape collapses it before it closes. Focus returns to whatever opened it, or to
 * `returnFocusRef`. The caller owns the thread and what sending means.
 */
export function ConversationPanel({ title, meta, tools, label, onClose, composer, returnFocusRef, docked = false, autoFocus = false, focusToken, children }: {
  title: string;
  /** Who answers here, such as the runtime's name, beside the title. */
  meta?: string;
  /** Controls below the input, such as the model selector. */
  tools?: ReactNode;
  label: string;
  onClose(): void;
  composer: ConversationPanelComposer;
  /** The control that toggles the panel; focus returns there when the opener cannot take it. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Part of the page rather than an overlay, such as a panel restored open beside its surface. */
  docked?: boolean;
  /** Docked only: move focus to the composer when the panel mounts, because the person opened it. */
  autoFocus?: boolean;
  /** Changes when the caller hands the panel a question from elsewhere; the composer takes focus. */
  focusToken?: number;
  children: ReactNode;
}) {
  const fieldId = useId();
  const hintId = useId();
  const root = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const { draft, onDraftChange } = composer;
  const scroller = useConversationScroll();
  // In a side sheet the panel can take the page's place; Escape gives it back before it closes anything.
  const sheet = useSideSheetExpansion();
  const closeOrCollapse = () => (sheet.expanded ? sheet.setExpanded(false, false) : onClose());
  useDialogFocusBoundary({ dialogRef: root, initialFocusRef: field, fallbackReturnFocusRef: returnFocusRef, trapFocus: false, busy: false, onClose: closeOrCollapse, active: !docked });
  // Mount-only: a docked panel restored from the person's layout must not steal focus.
  const focusOnMount = useRef(docked && autoFocus);
  useEffect(() => {
    if (focusOnMount.current) field.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (focusToken) field.current?.focus({ preventScroll: true });
  }, [focusToken]);
  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (sheet.available && isExpandShortcut(event)) {
      event.preventDefault();
      sheet.setExpanded(!sheet.expanded, false);
      return;
    }
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (sheet.expanded) {
      event.preventDefault();
      sheet.setExpanded(false, false);
      return;
    }
    if (!docked) return;
    event.preventDefault();
    onClose();
    returnFocusRef?.current?.focus({ preventScroll: true });
  };
  const canSend = !composer.held && !composer.sending && draft.trim().length > 0;
  function submit() {
    if (!canSend) return;
    const text = draft.trim();
    onDraftChange('');
    composer.onSubmit(text);
    void scroller.scrollToBottom();
    field.current?.focus();
  }
  const { stop } = composer;
  // Where nothing can be sent now, the one control stops the work (DESIGN.md 6.5).
  const stopShown = Boolean(stop) && !canSend && !composer.sending;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    submit();
  };
  return (
    <aside ref={root} className="tm-side-conversation" aria-label={label} tabIndex={-1} onKeyDown={onPanelKeyDown}>
      <header className="tm-side-conversation__head">
        <AgentMark className="tm-side-conversation__mark" />
        <strong>{title}</strong>
        {meta ? <span className="tm-side-conversation__meta">{meta}</span> : null}
        <span className="tm-side-conversation__actions">
          {sheet.available ? (
            <ExpandToggle expanded={sheet.expanded} subject={title} onToggle={(animate) => sheet.setExpanded(!sheet.expanded, animate)} />
          ) : null}
          <Tooltip label="Close" shortcut="Esc">
            <button type="button" className="tm-iconbtn" aria-label={`Close ${title}`} onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </Tooltip>
        </span>
      </header>
      <Conversation instance={scroller} label={label} className="tm-side-conversation__log">
        <div className="tm-side-conversation__thread">{children}</div>
      </Conversation>
      <form
        className="tm-composer tm-side-conversation__composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {composer.above}
        <label className="tm-visually-hidden" htmlFor={fieldId}>{composer.placeholder}</label>
        <textarea
          ref={field}
          id={fieldId}
          className="tm-composer__input"
          rows={2}
          value={draft}
          placeholder={composer.placeholder}
          aria-describedby={composer.hint ? hintId : undefined}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="tm-composer__toolbar">
          {tools ? <div className="tm-side-conversation__tools">{tools}</div> : null}
          {/* Always rendered: it takes the free width, so the actions sit at the right. */}
          <span id={hintId} className="tm-composer__hint" title={composer.hint}>{composer.hint}</span>
          {stop && stopShown ? (
            <SendControl state={stop.stopping ? 'stopping' : 'stop'} label="Stop" disabled={stop.held} onStop={stop.onStop} />
          ) : (
            <SendControl state={composer.sending ? 'sending' : 'send'} label={composer.sendLabel ?? 'Send'} disabled={!canSend && !composer.sending} />
          )}
        </div>
      </form>
    </aside>
  );
}
