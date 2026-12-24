import { useId, useRef, type ReactNode } from 'react';
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresenceProps } from './presence';

/**
 * Asks before something that cannot be undone: the title names the act, the confirm button
 * names the object, and Cancel comes first (DESIGN.md §10, destructive actions).
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onCancel,
  onConfirm,
  children
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onCancel(): void;
  onConfirm(): void;
  /** One choice the act takes, between the body and the actions. */
  children?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, busy: false, onClose: onCancel });
  return (
    <div ref={dialogRef} tabIndex={-1} {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="tm-modal__scrim" onClick={onCancel} />
      <div className="tm-modal__panel tm-confirm">
        <h2 id={titleId}>{title}</h2>
        <p>{body}</p>
        {children}
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" onClick={onCancel}>Cancel</button>
          <button type="button" className="danger-button" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
