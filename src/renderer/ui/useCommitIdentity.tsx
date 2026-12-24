import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { GitIdentity } from '../../shared/taskCommits';
import type { RendererOperations } from '../../shared/host/operations';
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresenceProps } from './presence';
import { ActionButton, ActionError, refusalCode, useAction } from './useAction';

/**
 * Asks who the person's commits name, once, where Git names no one: `run` does a step that may
 * commit, and one the host refuses for that waits for the answer, then runs again. A canceled
 * question gives the step its refusal.
 */
export function useCommitIdentity(ops: Pick<RendererOperations, 'updateAppSettings'>) {
  const [asked, setAsked] = useState<{ answer(given: boolean): void }>();
  const settle = (given: boolean) => {
    asked?.answer(given);
    setAsked(undefined);
  };
  return {
    /** The question is open. */
    open: Boolean(asked),
    run: async <T,>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (caught) {
        if (refusalCode(caught) !== 'COMMIT_IDENTITY_REQUIRED') throw caught;
        if (!await new Promise<boolean>((answer) => setAsked({ answer }))) throw caught;
        return work();
      }
    },
    dialog: (fallbackReturnFocusRef: RefObject<HTMLElement | null>) => (asked ? (
      <CommitIdentityModal
        onCancel={() => settle(false)}
        onSave={async (commitIdentity) => {
          await ops.updateAppSettings({ commitIdentity });
          settle(true);
        }}
        fallbackReturnFocusRef={fallbackReturnFocusRef}
      />
    ) : null)
  };
}

function CommitIdentityModal({ onCancel, onSave, fallbackReturnFocusRef }: {
  onCancel(): void;
  onSave(identity: GitIdentity): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const save = useAction();
  const busy = Boolean(save.running);
  const titleId = useId();
  const panelRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef: panelRef, initialFocusRef: nameRef, fallbackReturnFocusRef, busy, onClose: onCancel });
  const incomplete = !name.trim() || !email.trim();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!incomplete) void save.run(() => onSave({ name, email }));
  };
  return (
    <div {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <form ref={panelRef} className="tm-modal__panel" tabIndex={-1} onSubmit={submit}>
        <h3 id={titleId}>Commit author</h3>
        <p>Git has no name and email here. Task Monki uses these until it does.</p>
        <label className="field">
          <span>Name</span>
          <input ref={nameRef} value={name} autoComplete="name" disabled={busy} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field tm-modal__field">
          <span>Email</span>
          <input type="email" value={email} autoComplete="email" disabled={busy} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <ActionError error={save.error} />
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={busy} onClick={onCancel}>Cancel</button>
          <ActionButton action={save} type="submit" className="primary-button" label="Save and commit" busyLabel="Saving…" disabled={incomplete} />
        </div>
      </form>
    </div>
  );
}
