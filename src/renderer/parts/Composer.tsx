import type { ChangeEvent, DragEvent, MouseEvent, ReactNode, RefObject } from 'react';
import type { AttachmentComposerItem } from '../model/taskAttachmentComposer';
import { Icon } from './Icon';
import { Attachment } from './Attachment';
import { usePending } from './pending';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';
import { piece, unseen } from './piece';

/** The files of a message that is being written, and how they come and go. */
export interface ComposerFiles {
  items: readonly AttachmentComposerItem[];
  isDragging: boolean;
  interactionBlocked: boolean;
  removeBlocked: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  selectFiles(event: ChangeEvent<HTMLInputElement>): void;
  dragEnter(event: DragEvent<HTMLElement>): void;
  dragOver(event: DragEvent<HTMLElement>): void;
  dragLeave(event: DragEvent<HTMLElement>): void;
  drop(event: DragEvent<HTMLElement>): void;
  remove(clientId: string): unknown;
}

/** Where a person writes to an agent: the field, its files, and one row of tools with its button at the end. On a page it is an object, and in a form a field. */
export function Composer({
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
  /** Controls after the add button, such as the model and access chips. */
  toolbarStart?: ReactNode;
  toolbarAction?: ReactNode;
  className?: string;
  compact?: boolean;
  removeDisabled?: boolean;
  bindDropTarget?: boolean;
}) {
  return (
    <div
      {...piece('sheet-foot')}
      className={`tm-composer field__prompt-shell ${className} ${compact ? 'tm-composer--paused' : ''} ${
        attachments?.isDragging ? 'field__prompt-shell--dragging' : ''
      }`.trim()}
      onDragEnter={attachments && bindDropTarget ? attachments.dragEnter : undefined}
      onDragOver={attachments && bindDropTarget ? attachments.dragOver : undefined}
      onDragLeave={attachments && bindDropTarget ? attachments.dragLeave : undefined}
      onDrop={attachments && bindDropTarget ? attachments.drop : undefined}
    >
      {children}
      {compact ? <span {...unseen}>{hint}</span> : null}
      {attachments && attachments.items.length > 0 ? (
        <ul className="task-attachments" aria-label={attachmentLabel}>
          {attachments.items.map((item) => (
            <Attachment
              key={item.clientId}
              item={item}
              onPreviewOpenChange={onPreviewOpenChange}
              disabled={removeDisabled || attachments.removeBlocked}
              onRemove={() => void attachments.remove(item.clientId)}
            />
          ))}
        </ul>
      ) : null}
      <div className="tm-composer__toolbar">
        {!compact ? <>
          {attachments && canAdd ? <>
            <input
              ref={attachments.inputRef}
              className="task-attachment-input"
              type="file"
              multiple
              disabled={attachments.interactionBlocked}
              tabIndex={-1}
              aria-hidden="true"
              onChange={attachments.selectFiles}
            />
            <Tooltip label={addButtonLabel}>
              <button
                type="button"
                className="tm-iconbtn task-attachment-add"
                aria-label={addButtonLabel}
                disabled={attachments.interactionBlocked}
                onClick={() => {
                  if (onAddButtonClick) onAddButtonClick();
                  else attachments.inputRef.current?.click();
                }}
              >
                <Icon name="plus" />
              </button>
            </Tooltip>
          </> : null}
          {toolbarStart}
          <span className="tm-composer__hint" title={typeof hint === 'string' ? hint : undefined}>{hint}</span>
        </> : null}
        {toolbarAction}
      </div>
      {attachments?.isDragging ? (
        <div className="task-attachment-drop" aria-hidden="true">
          <Icon name="plus" />
          <span>Drop to add</span>
        </div>
      ) : null}
    </div>
  );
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
      <button type={stop || onSend ? 'button' : 'submit'} className="tm-send" data-stops={stop} aria-label={name} aria-busy={pending || undefined}
        aria-disabled={held || disabled || undefined} aria-describedby={describedBy}
        onClick={(event) => {
          if (held || disabled) event.preventDefault();
          else if (state === 'stop') onStop?.();
          else onSend?.(event);
        }}>
        <Icon name="send" />
        <span className="tm-send__stop" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
