import type { ReactNode } from 'react';
import { Paperclip } from 'lucide-react';
import { ATTACHMENT_FILE_INPUT_ACCEPT } from '../../shared/attachments';
import type { TaskAttachmentController } from './useTaskAttachments';
import { AttachmentChip } from './AttachmentChip';
import { Tooltip } from './Tooltip';

export function AttachmentComposerShell({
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
  attachments?: TaskAttachmentController;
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
      className={`tm-composer field__prompt-shell ${className} ${compact ? 'tm-composer--paused' : ''} ${
        attachments?.isDragging ? 'field__prompt-shell--dragging' : ''
      }`.trim()}
      onDragEnter={attachments && bindDropTarget ? attachments.dragEnter : undefined}
      onDragOver={attachments && bindDropTarget ? attachments.dragOver : undefined}
      onDragLeave={attachments && bindDropTarget ? attachments.dragLeave : undefined}
      onDrop={attachments && bindDropTarget ? attachments.drop : undefined}
    >
      {children}
      {compact ? <span className="tm-visually-hidden">{hint}</span> : null}
      {attachments && attachments.items.length > 0 ? (
        <ul className="task-attachments" aria-label={attachmentLabel}>
          {attachments.items.map((item) => (
            <AttachmentChip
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
              accept={ATTACHMENT_FILE_INPUT_ACCEPT}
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
                <PaperclipIcon />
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
          <PaperclipIcon />
          <span>Drop to attach</span>
        </div>
      ) : null}
    </div>
  );
}

export function PaperclipIcon() {
  return <Paperclip aria-hidden="true" size={16} />;
}
