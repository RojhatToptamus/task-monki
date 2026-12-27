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

/** How wide a dialog is (DESIGN.md §10): a question, a form, and a file or a long text; and a search over the app, one size whatever it finds. */
export type DialogWidth = 'question' | 'form' | 'file' | 'find';

export interface DialogFrameProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'onSubmit'> {
  title: string;
  width?: DialogWidth;
  /** Stands near the top, so what changes its height moves nothing above it. */
  top?: boolean;
  /** As high as the window lets it, for a long text: what takes that text takes the room. */
  expanded?: boolean;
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
export function DialogFrame({ title, width = 'form', top, expanded, busy = false, onClose, onEscape = onClose, onSubmit, onOpenChange, panelRef, initialFocusRef, fallbackReturnFocusRef, returnFocus, shouldReturnFocus, children, ...panel }: DialogFrameProps) {
  const own = useRef<HTMLElement>(null);
  const ref = panelRef ?? own;
  const presence = usePresenceProps();
  useLayoutEffect(() => {
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useDialogFocusBoundary({ dialogRef: ref, busy, onClose: onEscape, ...(initialFocusRef ? { initialFocusRef } : {}), ...(fallbackReturnFocusRef ? { fallbackReturnFocusRef } : {}), ...(returnFocus !== undefined ? { returnFocus } : {}), ...(shouldReturnFocus ? { shouldReturnFocus } : {}) });
  const props = { 'aria-label': title, ...panel, className: 'p-dialog', 'data-width': expanded ? 'file' : width, 'data-expanded': expanded || undefined, role: 'dialog', 'aria-modal': true, tabIndex: -1 } as const;
  const dialog = (
    <div {...presence} {...piece('modal')} className="p-modal" data-top={top || undefined}>
      <div className="p-modal__scrim" onClick={busy ? undefined : onClose} />
      <StepSide.Provider value="end">{onSubmit ? <form {...props} ref={ref as RefObject<HTMLFormElement | null>} onSubmit={onSubmit}>{children}</form> : <div {...props} ref={ref as RefObject<HTMLDivElement | null>}>{children}</div>}</StepSide.Provider>
    </div>
  );
  // Markup rendered without a document has no layer to stand in.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.querySelector(pieces('app')) ?? document.body);
}

export interface DialogProps extends Omit<DialogFrameProps, 'onSubmit'> {
  onSubmit?(): void;
  /** A choice of what it asks for, in place of its title. The title is its name then. */
  views?: ReactNode;
  /** What changes the dialog itself, at the end of its head. */
  steps?: ReactNode;
  /** What the title alone does not say. */
  detail?: ReactNode;
  /** The step it runs: while it runs nothing closes the dialog, and why it did not go stands last in the body. */
  step?: Pick<Action, 'running' | 'error'>;
  /** Its step's button, filled, at the end of the foot. */
  action?: ReactNode;
  /** The button that closes it also ends the step that runs, and nothing else does. */
  cancels?: boolean;
  /** The button that closes it. With none the head has a close button. */
  close?: string | null;
  closeRef?: RefObject<HTMLButtonElement | null>;
  /** Another step, at the start of the foot, such as Delete. */
  aside?: ReactNode;
}

/** A dialog: its title, what it asks for, and its steps, the one that closes it first. The body scrolls between the others. */
export function Dialog({ title, views, steps, detail, step, action, cancels = false, close = 'Cancel', closeRef, aside, onSubmit, children, ...frame }: DialogProps) {
  const titleId = useId();
  const detailId = useId();
  const panel = useRef<HTMLElement>(null);
  const busy = frame.busy ?? Boolean(step?.running);
  return (
    // With nothing to fill in or decide, the panel itself has the focus: on its close button, its tooltip would open and take Escape.
    <DialogFrame {...(close === null ? { panelRef: panel, initialFocusRef: panel } : {})} {...frame} busy={busy} title={title} {...(views ? {} : { 'aria-label': undefined, 'aria-labelledby': titleId })} {...(detail ? { 'aria-describedby': detailId } : {})}
      {...(onSubmit ? { onSubmit: (event) => { event.preventDefault(); onSubmit(); } } : {})}>
      <div className="p-dialog__head">
        {views ?? <h2 id={titleId}>{title}</h2>}
        {steps || close === null ? <div className="p-dialog__steps p-quiet">{steps}{close === null ? <IconButton icon="close" label="Close" shortcut="Esc" disabled={busy} onPress={frame.onClose} /> : null}</div> : null}
      </div>
      <div className="p-dialog__body" data-detail={detail ? '' : undefined}>
        {detail ? <p id={detailId}>{detail}</p> : null}
        {children}
        <ActionError error={step?.error} />
      </div>
      {close === null && !action ? null : (
        <DialogFoot aside={aside}>
          {close === null ? null : <Button {...(closeRef ? { ref: closeRef } : {})} disabled={busy && !cancels} onPress={frame.onClose}>{close}</Button>}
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
      <div className="p-dialog__foot">
        {aside || said ? <div className="p-dialog__start">{aside}{said ? <p className="p-dialog__reason" aria-hidden="true">{said}</p> : null}</div> : null}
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
