import { useId, useLayoutEffect, useRef, type FormEvent, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresenceProps } from './presence';
import { StepReasons, StepSide, useStepReasons } from './steps';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { ActionError } from './Notice';
import { type Action } from './useAction';
import { piece, pieces } from './piece';

/** How wide a dialog is (DESIGN.md §10): a question, a form, a form with writing or many rows, a page of its own; and a search over the app, one size whatever it finds. */
export type DialogWidth = 'question' | 'form' | 'wide' | 'large' | 'find';

export interface DialogFrameProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'onSubmit'> {
  title: string;
  width?: DialogWidth;
  /** Stands near the top, so what changes its height moves nothing above it. */
  top?: boolean;
  /** Its step runs: nothing closes it. */
  busy?: boolean;
  onClose(): void;
  /** What Escape does where it is not closing. */
  onEscape?(): void;
  /** What Enter in one of its fields does. The panel is a form then. */
  onSubmit?(event: FormEvent<HTMLFormElement>): void;
  onOpenChange?: ((open: boolean) => void) | undefined;
  panelRef?: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Where the focus goes when the control that opened it is gone. */
  fallbackReturnFocusRef?: RefObject<HTMLElement | null> | undefined;
  returnFocus?: HTMLElement | null | undefined;
  shouldReturnFocus?(): boolean;
}

/**
 * The one frame of every dialog: over the dimmed app, in the app's own layer wherever it is opened from, with the
 * focus kept in it and given back, Escape and a press beside it as the way out, and one enter and exit.
 */
export function DialogFrame({ title, width = 'form', top, busy = false, onClose, onEscape = onClose, onSubmit, onOpenChange, panelRef, initialFocusRef, fallbackReturnFocusRef, returnFocus, shouldReturnFocus, children, ...panel }: DialogFrameProps) {
  const own = useRef<HTMLElement>(null);
  const ref = panelRef ?? own;
  const presence = usePresenceProps();
  useLayoutEffect(() => {
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useDialogFocusBoundary({ dialogRef: ref, busy, onClose: onEscape, ...(initialFocusRef ? { initialFocusRef } : {}), ...(fallbackReturnFocusRef ? { fallbackReturnFocusRef } : {}), ...(returnFocus !== undefined ? { returnFocus } : {}), ...(shouldReturnFocus ? { shouldReturnFocus } : {}) });
  const props = { 'aria-label': title, ...panel, className: 'tm-dialog', 'data-width': width, role: 'dialog', 'aria-modal': true, tabIndex: -1 } as const;
  const dialog = (
    <div {...presence} {...piece('modal')} className="tm-modal" data-top={top || undefined}>
      <div className="tm-modal__scrim" onClick={busy ? undefined : onClose} />
      <StepSide.Provider value="end">{onSubmit ? <form {...props} ref={ref as RefObject<HTMLFormElement | null>} onSubmit={onSubmit}>{children}</form> : <div {...props} ref={ref as RefObject<HTMLDivElement | null>}>{children}</div>}</StepSide.Provider>
    </div>
  );
  // Markup rendered without a document has no layer to stand in.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.querySelector(pieces('app')) ?? document.body);
}

export interface DialogProps extends Omit<DialogFrameProps, 'onSubmit'> {
  onSubmit?(): void;
  /** What the title alone does not say. */
  detail?: ReactNode;
  /** The step it runs: while it runs nothing closes the dialog, and why it did not go stands last in the body. */
  step?: Pick<Action, 'running' | 'error'>;
  /** Its step's button, filled, at the end of the foot. */
  action?: ReactNode;
  /** The button that closes it. With none the head has a close button. */
  close?: string | null;
  closeRef?: RefObject<HTMLButtonElement | null>;
  /** Another step, at the start of the foot, such as Delete. */
  aside?: ReactNode;
}

/** A dialog: its title, what it asks for, and its steps, the one that closes it first. The body scrolls between the others. */
export function Dialog({ title, detail, step, action, close = 'Cancel', closeRef, aside, onSubmit, children, ...frame }: DialogProps) {
  const titleId = useId();
  const detailId = useId();
  const panel = useRef<HTMLElement>(null);
  const busy = frame.busy ?? Boolean(step?.running);
  return (
    // With nothing to fill in or decide, the panel itself has the focus: on its close button, its tooltip would open and take Escape.
    <DialogFrame {...(close === null ? { panelRef: panel, initialFocusRef: panel } : {})} {...frame} busy={busy} title={title} aria-label={undefined} aria-labelledby={titleId} {...(detail ? { 'aria-describedby': detailId } : {})}
      {...(onSubmit ? { onSubmit: (event) => { event.preventDefault(); onSubmit(); } } : {})}>
      <div className="tm-dialog__head">
        <h2 id={titleId}>{title}</h2>
        {close === null ? <IconButton icon="close" label="Close" shortcut="Esc" disabled={busy} onPress={frame.onClose} /> : null}
      </div>
      <div className="tm-dialog__body">
        {detail ? <p id={detailId}>{detail}</p> : null}
        {children}
        <ActionError error={step?.error} />
      </div>
      {close === null && !action ? null : (
        <DialogFoot aside={aside}>
          {close === null ? null : <Button {...(closeRef ? { ref: closeRef } : {})} disabled={busy} onPress={frame.onClose}>{close}</Button>}
          {action}
        </DialogFoot>
      )}
    </DialogFrame>
  );
}

/** The steps of a dialog, the main one last. At the start of their line stands another step, and why one of them waits. */
export function DialogFoot({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  const [said, put] = useStepReasons();
  return (
    <StepReasons.Provider value={put}>
      <div className="tm-dialog__foot">
        {aside || said ? <div className="tm-dialog__start">{aside}{said ? <p className="tm-dialog__reason" aria-hidden="true">{said}</p> : null}</div> : null}
        {children}
      </div>
    </StepReasons.Provider>
  );
}

/**
 * Asks before something that cannot be undone: the title names the act, the confirm button names the object, and
 * Cancel comes first and has the focus (DESIGN.md §10, destructive actions). With an `action` it waits for the
 * step and shows why it did not go; without one the caller closes it and the step goes on behind it.
 */
export function ConfirmDialog({ body, confirmLabel, busyLabel, action, held, danger = true, onCancel, onConfirm, children, ...frame }: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  action?: Action;
  /** Why the act cannot be done now. */
  held?: string | undefined;
  /** Off for an act that takes nothing away. */
  danger?: boolean;
  onCancel(): void;
  onConfirm(): unknown;
  /** One choice that the act takes. */
  children?: ReactNode;
} & Pick<DialogFrameProps, 'fallbackReturnFocusRef' | 'returnFocus' | 'onOpenChange'>) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog {...frame} width="question" detail={body} {...(action ? { step: action } : {})} onClose={onCancel} initialFocusRef={cancel} closeRef={cancel}
      action={<Button look={danger ? 'danger' : 'main'} state={action?.state()} busy={busyLabel} held={held}
        onPress={() => { if (action) void action.run(async () => { await onConfirm(); }); else void onConfirm(); }}>{confirmLabel}</Button>}>
      {children}
    </Dialog>
  );
}

/** A choice of a dialog that is on or off, with the line that explains it. */
export function DialogCheck({ checked, disabled, onChange, note, children }: { checked: boolean; disabled?: boolean; onChange(checked: boolean): void; note?: ReactNode; children: ReactNode }) {
  return (
    <label className="tm-dialog__check" data-disabled={disabled || undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{children}{note ? <small>{note}</small> : null}</span>
    </label>
  );
}
