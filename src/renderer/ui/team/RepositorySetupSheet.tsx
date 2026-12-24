import { Plus, X } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { GitHostRepositoryId, GitHubRepositoryName } from '../../../shared/gitHostRepository';
import {
  REPOSITORY_SECRET_LIMITS,
  REPOSITORY_SETUP_LIMITS,
  repositorySecretProblem,
  repositorySetupProblem,
  type RepositorySecretName,
  type RepositorySetup,
  type RepositorySetupVariable
} from '../../../shared/repositorySetup';
import { clockOrDay } from '../../model/formatting';
import type { HubClient } from '../../api/hubClient';
import { useDialogFocusBoundary } from '../dialogFocus';
import { usePresenceProps } from '../presence';
import { Tooltip } from '../Tooltip';
import { BusyButton, ActionButton, ActionError, useAction, type Action, type ActionState } from '../useAction';
import { useRepositorySetup } from './useRepositorySetup';

/**
 * A team's repository's setup, opened from its row in Settings › Repositories: owners and
 * admins edit the script and the variables, and set, replace and remove its secrets (`canEdit`);
 * every other member reads the script and variables, and the secrets' names. A secret's value is
 * write-only. Setup runs on the team's runners alone, never on a person's own computer. What is
 * saved applies to the next new worktree's setup and the next preview run; a secret applies as it
 * is set. Closing returns focus to `returnFocus`, the control that opened it.
 */
export function RepositorySetupSheet({ client, organizationId, repository, canEdit, onClose, returnFocus }: {
  client: HubClient;
  organizationId: string;
  repository: GitHubRepositoryName & { id: GitHostRepositoryId };
  canEdit: boolean;
  onClose(): void;
  returnFocus?: HTMLElement | null;
}) {
  const { setup, error, reload, save, setSecret, removeSecret } = useRepositorySetup(client, organizationId, repository.id);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Saving the setup holds the sheet; a secret applies on its own.
  const saving = useAction();
  const busy = Boolean(saving.running);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, busy, onClose, ...(returnFocus ? { returnFocus } : {}) });
  const title = `Setup for ${repository.name}`;
  return (
    <div ref={dialogRef} {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <div className="tm-modal__scrim" onClick={busy ? undefined : onClose} />
      <div className="tm-modal__panel tm-repository-setup">
        <h3 id={titleId} className="tm-repository-setup__head">{title}</h3>
        {!setup ? (
          <>
            <div className="tm-repository-setup__body">
              {error ? <p className="tm-error" role="alert">{error}</p> : <p className="tm-repository-setup__quiet tm-shimmer">Reading setup…</p>}
            </div>
            <div className="tm-modal__actions tm-repository-setup__actions">
              {error ? <button type="button" className="outline-button" onClick={reload}>Try again</button> : null}
              <button type="button" className={error ? 'primary-button' : 'outline-button'} onClick={onClose}>Close</button>
            </div>
          </>
        ) : canEdit ? (
          <SetupForm setup={setup} saving={saving} onSave={save} onClose={onClose}
            secrets={<SecretsEditor secrets={setup.secrets} busy={busy} onSet={setSecret} onRemove={removeSecret} />} />
        ) : (
          <SetupRead setup={setup} secrets={setup.secrets} onClose={onClose} />
        )}
      </div>
    </div>
  );
}

/** Where and when the script runs: on the team's runners only, never on a person's own computer. */
const SCRIPT_RUNS = 'Runs with /bin/sh -e on the team\'s runners, in each new worktree, before the first turn.';

/** A variable as the form holds it: its row's key keeps focus in the field being edited. */
interface Row extends RepositorySetupVariable {
  key: number;
}

function SetupForm({ setup, saving, onSave, onClose, secrets }: {
  setup: RepositorySetup;
  saving: Action;
  onSave(setup: RepositorySetup): Promise<void>;
  onClose(): void;
  /** The secrets' own section, which applies as each is set, apart from Save. */
  secrets: ReactNode;
}) {
  const scriptId = useId();
  const scriptHelpId = useId();
  const variablesId = useId();
  const variablesHelpId = useId();
  const nextKey = useRef(setup.environment.length);
  const [script, setScript] = useState(setup.script);
  const [rows, setRows] = useState<Row[]>(() => setup.environment.map((variable, key) => ({ ...variable, key })));
  const busy = Boolean(saving.running);
  // An edit puts away why the last save did not go.
  const change = (key: number, field: keyof RepositorySetupVariable, value: string) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    saving.clear();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void saving.run(async () => {
      // A row left empty is no variable.
      const next: RepositorySetup = {
        script,
        environment: rows.filter((row) => row.name.trim() || row.value).map((row) => ({ name: row.name.trim(), value: row.value }))
      };
      const problem = repositorySetupProblem(next);
      if (problem) throw new Error(problem);
      await onSave(next);
      onClose();
    });
  };
  return (
    <form className="tm-repository-setup__form" onSubmit={submit}>
      <div className="tm-repository-setup__body">
        <label className="field" htmlFor={scriptId}>
          <span>Script</span>
          <textarea id={scriptId} className="tm-repository-setup__script" rows={6} value={script} disabled={busy} placeholder="npm ci"
            spellCheck={false} autoComplete="off" aria-describedby={scriptHelpId} maxLength={REPOSITORY_SETUP_LIMITS.scriptBytes}
            onChange={(event) => { setScript(event.target.value); saving.clear(); }} />
          <small id={scriptHelpId}>{SCRIPT_RUNS}</small>
        </label>
        <div className="field">
          <span id={variablesId}>Variables</span>
          <div className="tm-repository-setup__variables" role="table" aria-labelledby={variablesId} aria-describedby={variablesHelpId}>
            {rows.map((row) => {
              const name = row.name.trim() || 'New variable';
              return (
                <div className="tm-repository-setup__variable" role="row" key={row.key}>
                  <span role="cell" className="field">
                    <input className="tm-repository-setup__mono" value={row.name} disabled={busy} placeholder="NAME" aria-label={`${name} name`}
                      spellCheck={false} autoComplete="off" autoFocus={row.key >= setup.environment.length && !row.name}
                      onChange={(event) => change(row.key, 'name', event.target.value)} />
                  </span>
                  <span role="cell" className="field">
                    <input className="tm-repository-setup__mono" value={row.value} disabled={busy} placeholder="value" aria-label={`${name} value`}
                      spellCheck={false} autoComplete="off" onChange={(event) => change(row.key, 'value', event.target.value)} />
                  </span>
                  <span role="cell" className="tm-repository-setup__remove">
                    <Tooltip label="Remove"><button type="button" className="tm-iconbtn" aria-label={`Remove ${name}`} disabled={busy}
                      onClick={() => { setRows((current) => current.filter((candidate) => candidate.key !== row.key)); saving.clear(); }}>
                      <X size={16} aria-hidden="true" />
                    </button></Tooltip>
                  </span>
                </div>
              );
            })}
            <div className="tm-repository-setup__add">
              <button type="button" className="ghost-button" disabled={busy || rows.length >= REPOSITORY_SETUP_LIMITS.variables}
                onClick={() => setRows((current) => [...current, { key: nextKey.current++, name: '', value: '' }])}>
                <Plus size={16} aria-hidden="true" />
                Add variable
              </button>
            </div>
          </div>
          <small id={variablesHelpId}>Setup, the agent and previews on the team's runners get these. Every member can read them.</small>
        </div>
        {secrets}
        <ActionError error={saving.error} />
      </div>
      <div className="tm-modal__actions tm-repository-setup__actions">
        <button type="button" className="outline-button" disabled={busy} onClick={onClose}>Cancel</button>
        <ActionButton action={saving} type="submit" className="primary-button" label="Save" busyLabel="Saving…" />
      </div>
    </form>
  );
}

function SetupRead({ setup, secrets, onClose }: { setup: RepositorySetup; secrets: RepositorySecretName[]; onClose(): void }) {
  const variablesId = useId();
  const secretsId = useId();
  const saved = setup.script.trim() || setup.environment.length > 0 || secrets.length > 0;
  return (
    <>
      <div className="tm-repository-setup__body">
        {!saved ? <p className="tm-repository-setup__quiet">No setup saved.</p> : <>
          <section className="tm-repository-setup__section">
            <h4>Script</h4>
            {setup.script.trim()
              ? <>
                <pre className="tm-repository-setup__well">{setup.script}</pre>
                <p className="tm-repository-setup__quiet">{SCRIPT_RUNS}</p>
              </>
              : <p className="tm-repository-setup__quiet">No script.</p>}
          </section>
          <section className="tm-repository-setup__section">
            <h4 id={variablesId}>Variables</h4>
            {setup.environment.length
              ? <dl className="tm-repository-setup__facts" aria-labelledby={variablesId}>
                {setup.environment.map((variable) => (
                  <div key={variable.name}><dt>{variable.name}</dt><dd>{variable.value}</dd></div>
                ))}
              </dl>
              : <p className="tm-repository-setup__quiet">No variables.</p>}
          </section>
          <section className="tm-repository-setup__section">
            <h4 id={secretsId}>Secrets</h4>
            {secrets.length
              ? <dl className="tm-repository-setup__facts" aria-labelledby={secretsId}>
                {secrets.map((secret) => (
                  <div key={secret.name}><dt>{secret.name}</dt><dd className="tm-repository-setup__when">{setWords(secret.updatedAt)}</dd></div>
                ))}
              </dl>
              : <p className="tm-repository-setup__quiet">No secrets.</p>}
          </section>
        </>}
      </div>
      <div className="tm-modal__actions tm-repository-setup__actions">
        <button type="button" className="primary-button" onClick={onClose}>Close</button>
      </div>
    </>
  );
}

/** When a secret was set, as one fact: "Set at 2:31 PM", "Set on Nov 23". */
function setWords(updatedAt: string): string {
  const when = clockOrDay(updatedAt);
  return when ? `Set ${when.today ? 'at' : 'on'} ${when.text}` : 'Set';
}

/**
 * The repository's secrets for owners and admins: each by its name and when it was set, with
 * Replace and Remove; "Add secret" opens a name and a masked value. A value never comes back, so
 * Replace starts from an empty one, and Remove asks once, since nothing restores what it removes.
 * Each applies as it is set, apart from the form's Save.
 */
function SecretsEditor({ secrets, busy, onSet, onRemove }: {
  secrets: RepositorySecretName[];
  busy: boolean;
  onSet(secret: { name: string; value: string }): Promise<void>;
  onRemove(name: string): Promise<void>;
}) {
  const labelId = useId();
  const helpId = useId();
  /** The secret being added (`name` absent) or replaced. */
  const [entry, setEntry] = useState<{ name?: string }>();
  const [removing, setRemoving] = useState<string>();
  // One secret's step at a time; why the last failed, or what the typed one lacks, stands under them.
  const step = useAction<'remove' | 'save'>();
  const [problem, setProblem] = useState<string>();
  const pending = Boolean(step.running);
  const held = busy || pending;
  const act = (work: () => Promise<void>, kind: 'remove' | 'save') => step.run(async () => {
    await work();
    setEntry(undefined);
    setRemoving(undefined);
  }, kind);
  const open = (next: { name?: string } | undefined) => {
    setEntry(next);
    setRemoving(undefined);
    setProblem(undefined);
    step.clear();
  };
  return (
    <div className="field">
      <span id={labelId}>Secrets</span>
      <div className="tm-repository-setup__variables" role="group" aria-labelledby={labelId} aria-describedby={helpId}>
        {secrets.length ? (
          <ul className="tm-repository-setup__facts tm-repository-setup__secrets">
            {secrets.map((secret) => (
              <li key={secret.name}>
                <div className="tm-repository-setup__secret">
                  <span className="tm-repository-setup__secret-name">{secret.name}</span>
                  <span className="tm-repository-setup__when">{setWords(secret.updatedAt)}</span>
                  <span className="tm-repository-setup__secret-actions">
                    {removing === secret.name ? (
                      <>
                        <button type="button" className="outline-button button--sm" disabled={pending} onClick={() => setRemoving(undefined)}>Cancel</button>
                        <ActionButton action={step} step="remove" className="danger-button button--sm" label="Remove secret" busyLabel="Removing…"
                          disabled={held} onRun={async () => {
                            await onRemove(secret.name);
                            setRemoving(undefined);
                          }} />
                      </>
                    ) : (
                      <>
                        <button type="button" className="ghost-button button--sm" aria-label={`Replace ${secret.name}`} disabled={held}
                          aria-expanded={entry?.name === secret.name} onClick={() => open({ name: secret.name })}>Replace</button>
                        <Tooltip label="Remove"><button type="button" className="tm-iconbtn" aria-label={`Remove ${secret.name}`} disabled={held}
                          onClick={() => { open(undefined); setRemoving(secret.name); }}>
                          <X size={16} aria-hidden="true" />
                        </button></Tooltip>
                      </>
                    )}
                  </span>
                </div>
                {entry?.name === secret.name ? (
                  <SecretEntry name={secret.name} held={pending} state={step.state('save')} onCancel={() => open(undefined)}
                    onSave={(value) => act(() => onSet({ name: secret.name, value }), 'save')} onProblem={setProblem} />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {entry && entry.name === undefined ? (
          <SecretEntry held={pending} state={step.state('save')} onCancel={() => open(undefined)}
            onSave={(value, name) => act(() => onSet({ name: name!, value }), 'save')} onProblem={setProblem} />
        ) : (
          <div className="tm-repository-setup__add">
            <button type="button" className="ghost-button" disabled={held || secrets.length >= REPOSITORY_SECRET_LIMITS.secrets} onClick={() => open({})}>
              <Plus size={16} aria-hidden="true" />
              Add secret
            </button>
          </div>
        )}
        {problem ? <p className="tm-error" role="alert">{problem}</p> : <ActionError error={step.error} />}
      </div>
      <small id={helpId}>Setup and preview runs on the team's runners get these. Nobody can read a value back.</small>
    </div>
  );
}

/**
 * A secret's name (when it is new) and its masked value, saved on its own button or Enter: inside the
 * setup's form, Enter here sets the secret, never the form.
 */
function SecretEntry({ name, held, state, onSave, onCancel, onProblem }: {
  name?: string;
  /** A secret's step runs. */
  held: boolean;
  /** Saving this one. */
  state: ActionState;
  onSave(value: string, name?: string): Promise<unknown>;
  onCancel(): void;
  onProblem(problem: string | undefined): void;
}) {
  const [typed, setTyped] = useState('');
  const [value, setValue] = useState('');
  const shown = name ?? (typed.trim() || 'New secret');
  const save = () => {
    const secret = { name: name ?? typed.trim(), value };
    const problem = repositorySecretProblem(secret);
    if (problem) {
      onProblem(problem);
      return;
    }
    void onSave(secret.value, secret.name);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!held) save();
    } else if (event.key === 'Escape') {
      // Closes the entry, not the sheet: the sheet leaves a key already taken.
      event.preventDefault();
      onCancel();
    }
  };
  return (
    <div className="tm-repository-setup__entry">
      <div className="tm-repository-setup__variable">
        {name === undefined ? (
          <span className="field">
            <input className="tm-repository-setup__mono" value={typed} disabled={held} placeholder="NAME" aria-label="New secret name"
              spellCheck={false} autoComplete="off" autoFocus maxLength={REPOSITORY_SECRET_LIMITS.nameLength}
              onKeyDown={keys} onChange={(event) => { setTyped(event.target.value); onProblem(undefined); }} />
          </span>
        ) : null}
        <span className={name === undefined ? 'field' : 'field tm-repository-setup__entry-value'}>
          <input type="password" className="tm-repository-setup__mono" value={value} disabled={held} placeholder="value" aria-label={`${shown} value`}
            spellCheck={false} autoComplete="new-password" autoFocus={name !== undefined}
            onKeyDown={keys} onChange={(event) => { setValue(event.target.value); onProblem(undefined); }} />
        </span>
      </div>
      <div className="tm-repository-setup__entry-actions">
        <button type="button" className="outline-button button--sm" disabled={held} onClick={onCancel}>Cancel</button>
        <BusyButton className="outline-button button--sm" state={state} label="Save secret" busyLabel="Saving…" disabled={held} onClick={save} />
      </div>
    </div>
  );
}
