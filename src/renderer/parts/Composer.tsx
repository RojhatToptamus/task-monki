import { Children, useId, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import { Attachment, Attachments, type ComposerFiles } from './Attachment';
import { FieldError, FieldTie } from './Field';
import { usePending } from './pending';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';
import { piece, unseen } from './piece';
import { Steps } from './steps';

/**
 * Where a person writes to an agent: the files, the words in a `TextField`, and one row of tools with its button at the end. On
 * a page it is an object, and in a form a field. `over` is what the word at the caret brings up, and `note` or `error` stands
 * under the tools.
 */
export function Composer({
  message,
  line,
  over,
  top,
  note,
  error,
  errorId,
  attachments,
  canAdd = true,
  children,
  attachmentLabel,
  addButtonLabel = 'Add files',
  onAddButtonClick,
  onPreviewOpenChange,
  hint,
  toolbarStart,
  toolbarAction,
  className = '',
  compact = false,
  removeDisabled = false,
  bindDropTarget = true
}: {
  /** It is a message field of its own, so its menus stand clear of all of it. */
  message?: boolean;
  /** Its tools stand beside the last line of the words. In a narrow place they go under them. */
  line?: boolean;
  over?: ReactNode;
  /** What the words are about, and files that are kept already. */
  top?: ReactNode;
  /** Why nothing can be sent now. */
  note?: ReactNode;
  /** Why the words did not go. */
  error?: ReactNode;
  errorId?: string;
  /** The composer's files; a composer that takes none (a request to the driver) leaves it out. */
  attachments?: ComposerFiles;
  /** False shows the files, to be removed, with no way to add more. */
  canAdd?: boolean;
  children: ReactNode;
  attachmentLabel?: string;
  /** The add control's name, in its tooltip and accessible label. */
  addButtonLabel?: string;
  onAddButtonClick?(): void;
  onPreviewOpenChange?(open: boolean): void;
  /** One line of state beside the action, only when it changes what sending does. */
  hint?: ReactNode;
  /** Controls after the add button, such as the chip of the model. */
  toolbarStart?: ReactNode;
  toolbarAction?: ReactNode;
  className?: string;
  compact?: boolean;
  removeDisabled?: boolean;
  bindDropTarget?: boolean;
}) {
  return (
    <div
      {...(message ? piece('chat-field') : {})}
      data-line={line || undefined}
      data-dragging={attachments?.isDragging || undefined}
      className={`p-composer ${className} ${compact ? 'p-composer--paused' : ''}`.trim()}
      onDragEnter={attachments && bindDropTarget ? attachments.dragEnter : undefined}
      onDragOver={attachments && bindDropTarget ? attachments.dragOver : undefined}
      onDragLeave={attachments && bindDropTarget ? attachments.dragLeave : undefined}
      onDrop={attachments && bindDropTarget ? attachments.drop : undefined}
    >
      {over ? <div className="p-menu p-composer__over" {...piece('menu')}>{over}</div> : null}
      {top ? <div className="p-composer__top">{top}</div> : null}
      {attachments && attachments.items.length > 0 ? (
        <Attachments label={attachmentLabel}>
          {attachments.items.map((item) => (
            <Attachment
              key={item.clientId}
              item={item}
              onPreviewOpenChange={onPreviewOpenChange}
              disabled={removeDisabled || attachments.removeBlocked}
              onRemove={() => void attachments.remove(item.clientId)}
            />
          ))}
        </Attachments>
      ) : null}
      {children}
      {compact ? <span {...unseen}>{hint}</span> : null}
      {/* In a form its words have the name of the field, and its tools have their own. */}
      {attachments || toolbarStart || toolbarAction || hint ? <FieldTie.Provider value={{}}><div className="p-composer__toolbar p-quiet">
        {!compact ? <>
          {attachments && canAdd ? <>
            <input
              ref={attachments.inputRef}
              className="p-attachment-input"
              type="file"
              multiple
              disabled={attachments.interactionBlocked}
              tabIndex={-1}
              aria-hidden="true"
              onChange={attachments.selectFiles}
            />
            <IconButton icon="plus" label={addButtonLabel} disabled={attachments.interactionBlocked} onPress={() => {
              if (onAddButtonClick) onAddButtonClick();
              else attachments.inputRef.current?.click();
            }} />
          </> : null}
          {toolbarStart}
          <span className="p-composer__hint" title={typeof hint === 'string' ? hint : undefined}>{hint}</span>
        </> : null}
        {toolbarAction}
      </div></FieldTie.Provider> : null}
      {error ? <div className="p-composer__note" data-words=""><FieldError {...(errorId ? { id: errorId } : {})}>{error}</FieldError></div> : null}
      {note ? <p className="p-composer__note" data-words="">{note}</p> : null}
      {attachments?.isDragging ? (
        <div className="p-attachment-drop" aria-hidden="true">
          <Icon name="plus" />
          <span>Drop to add</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A composer with what waits over it, on one ground: `List`s of `Row`s. What `asks` (an `Ask`) lies on top, and is one raised body with
 * the field that answers it.
 */
export function ComposerStack({ asks, waiting, children }: { asks?: ReactNode; waiting?: ReactNode; children: ReactNode }) {
  return <div className="p-composer-stack" data-asks={asks ? '' : undefined} data-waits={asks ? '' : undefined} {...piece('sheet-foot')}>{asks}<div className="p-composer-stack__waiting p-low">{waiting}</div>{children}</div>;
}

/**
 * What only the person can settle, on the field that answers it. The question leads. Under it stands why, then what it is about,
 * which scrolls in a low window. Its steps stand at the end, on the line of the question where there is room.
 */
export function Ask({ ref, id: named, title, note, steps, children }: {
  ref?: Ref<HTMLElement>;
  id?: string;
  title: ReactNode;
  note?: ReactNode;
  /** The main one first. Without them what it is about has its own. */
  steps?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const about = Children.toArray(children).length > 0;
  const does = Children.toArray(steps).length > 0;
  return (
    <section ref={ref} id={named} className="p-ask p-low" {...piece('request')} aria-labelledby={id} data-about={about || undefined}>
      <div className="p-ask__words"><h3 id={id} className="p-ask__title">{title}</h3>{note ? <div className="p-ask__note" data-words="">{note}</div> : null}</div>
      {about ? does ? <div className="p-ask__about">{children}</div> : children : null}
      {does ? <div className="p-ask__steps"><Steps>{steps}</Steps></div> : null}
    </section>
  );
}

/** Holds the place of an `Ask` that another part of the page has, and has no box itself. */
export function AskSlot({ ref }: { ref: Ref<HTMLDivElement> }) {
  return <div ref={ref} className="p-ask-slot" />;
}

/** What a composer's one control does now (DESIGN.md 6.5, one control per action). */
export type SendState = 'send' | 'sending' | 'stop' | 'stopping';

/**
 * The one send and stop control of every message field: an arrow or a square in a fixed place, whose
 * state changes where it stands. Sending and stopping refuse a second press and show it after the
 * pending delay; its name always says what a press does now. It submits its form, or calls `onSend`
 * where the field is not in one.
 */
export function SendControl({ state, label, disabled = false, describedBy, shortcut = SUBMIT_SHORTCUT, stopShortcut, onSend, onStop }: {
  state: SendState;
  label: string;
  disabled?: boolean;
  describedBy?: string | undefined;
  shortcut?: string;
  stopShortcut?: string;
  onSend?(event: MouseEvent): void;
  onStop?(): void;
}) {
  const stop = state === 'stop' || state === 'stopping';
  const held = state === 'sending' || state === 'stopping';
  const pending = usePending(held);
  const name = state === 'stopping' ? 'Stopping' : stop ? 'Stop' : label;
  const keys = stop ? stopShortcut : shortcut;
  return (
    <Tooltip label={name} {...(keys ? { shortcut: keys } : {})} side="top">
      <button type={stop || onSend ? 'button' : 'submit'} className="p-send" data-stops={stop} aria-label={name} aria-busy={pending || undefined}
        aria-disabled={held || disabled || undefined} aria-describedby={describedBy}
        onClick={(event) => {
          if (held || disabled) event.preventDefault();
          else if (state === 'stop') onStop?.();
          else onSend?.(event);
        }}>
        <Icon name="send" />
        <span className="p-send__stop" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
