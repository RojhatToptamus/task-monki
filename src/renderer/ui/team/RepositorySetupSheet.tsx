import { useRef, useState, type KeyboardEvent } from 'react';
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
import { TextField } from '../../parts/TextField';
import { Code } from '../../parts/Code';
import { Fact, Facts } from '../../parts/Facts';
import { Field } from '../../parts/Field';
import { Group } from '../../parts/Group';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { Dialog } from '../../parts/Dialog';
import { Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { ActionError } from '../../parts/Notice';
import { Row } from '../../parts/Row';
import { Bone, Skeleton } from '../../parts/Skeleton';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { useAction, type ActionState } from '../../parts/useAction';
import { useRepositorySetup } from './useRepositorySetup';
import { Notice } from '../../parts/Notice';
import { Empty } from '../../parts/Empty';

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
  // Saving the setup holds the sheet; a secret applies on its own.
  const saving = useAction();
  const busy = Boolean(saving.running);
  // What the person changed, over what is saved.
  const [draft, setDraft] = useState<Draft>();
  const form = draft ?? (setup ? { script: setup.script, rows: setup.environment.map((variable, key) => ({ ...variable, key })) } : { script: '', rows: [] });
  const change = (next: Partial<Draft>) => {
    setDraft({ ...form, ...next });
    // An edit puts away why the last save did not go.
    saving.clear();
  };
  const submit = () => {
    if (!setup) return;
    void saving.run(async () => {
      // A row left empty is no variable.
      const next: RepositorySetup = {
        script: form.script,
        environment: form.rows.filter((row) => row.name.trim() || row.value).map((row) => ({ name: row.name.trim(), value: row.value }))
      };
      const problem = repositorySetupProblem(next);
      if (problem) throw new Error(problem);
      await save(next);
      onClose();
    });
  };
  return (
    <Dialog title={`Setup for ${repository.name}`} step={saving} close={setup && canEdit ? 'Cancel' : 'Close'} onClose={onClose} returnFocus={returnFocus}
      {...(canEdit ? { onSubmit: submit } : {})}
      action={!setup ? error ? <Button look="main" onPress={reload}>Try again</Button> : null
        : canEdit ? <Button look="main" state={saving.state()} busy="Saving…" submits>Save</Button> : null}>
      {!setup ? error ? <Notice>{error}</Notice> : <Skeleton><Text block><Bone size="medium" /></Text><Text block><Bone size="long" /></Text></Skeleton>
        : canEdit ? <SetupForm draft={form} busy={busy} onChange={change}>
          <SecretsEditor secrets={setup.secrets} busy={busy} onSet={setSecret} onRemove={removeSecret} />
        </SetupForm> : <SetupRead setup={setup} secrets={setup.secrets} />}
    </Dialog>
  );
}

/** Where and when the script runs: on the team's runners only, never on a person's own computer. */
const SCRIPT_RUNS = 'Runs with /bin/sh -e on the team\'s runners, in each new worktree, before the first turn.';

/** A variable as the form holds it: its row's key keeps focus in the field being edited, and one just added starts with it. */
interface VariableRow extends RepositorySetupVariable {
  key: number;
  added?: boolean;
}

interface Draft {
  script: string;
  rows: VariableRow[];
}

/** `children`: the secrets' own section, which applies as each is set, apart from Save. */
function SetupForm({ draft: { script, rows }, busy, onChange, children }: { draft: Draft; busy: boolean; onChange(next: Partial<Draft>): void; children: React.ReactNode }) {
  const nextKey = useRef<number>(REPOSITORY_SETUP_LIMITS.variables);
  const change = (key: number, field: keyof RepositorySetupVariable, value: string) => onChange({ rows: rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)) });
  return <>
    <Field label="Script" help={SCRIPT_RUNS}>
      <TextField code lines={8} value={script} disabled={busy} placeholder="npm ci" autoComplete="off" maxLength={REPOSITORY_SETUP_LIMITS.scriptBytes} onChange={(next) => onChange({ script: next })} />
    </Field>
    <Field group label="Variables" help="Setup, the agent and previews on the team's runners get these. Every member can read them."
      end={<Button icon="plus" disabled={busy || rows.length >= REPOSITORY_SETUP_LIMITS.variables} onPress={() => onChange({ rows: [...rows, { key: nextKey.current++, name: '', value: '', added: true }] })}>Add variable</Button>}>
      {rows.length ? (
        <Stack gap="lines" list label="Variables">
          {rows.map((row) => {
            const name = row.name.trim() || 'New variable';
            return (
              <Line fills key={row.key}>
                <TextField code label={`${name} name`} value={row.name} disabled={busy} placeholder="NAME" autoComplete="off" starts={row.added} onChange={(next) => change(row.key, 'name', next)} />
                <TextField code label={`${name} value`} value={row.value} disabled={busy} placeholder="value" autoComplete="off" onChange={(next) => change(row.key, 'value', next)} />
                <IconButton icon="close" label={`Remove ${name}`} disabled={busy} onPress={() => onChange({ rows: rows.filter((candidate) => candidate.key !== row.key) })} />
              </Line>
            );
          })}
        </Stack>
      ) : null}
    </Field>
    {children}
  </>;
}

function SetupRead({ setup, secrets }: { setup: RepositorySetup; secrets: RepositorySecretName[] }) {
  if (!setup.script.trim() && !setup.environment.length && !secrets.length) return <Empty>No setup saved</Empty>;
  return <>
    <Group title="Script">
      {setup.script.trim() ? <><Code label="Script">{setup.script}</Code><Text role="note" block>{SCRIPT_RUNS}</Text></> : <Empty size="sm">No script</Empty>}
    </Group>
    <Group title="Variables">
      {setup.environment.length ? <Facts wraps>{setup.environment.map((variable) => <Fact key={variable.name} label={<Text role="code">{variable.name}</Text>}><Text role="code">{variable.value}</Text></Fact>)}</Facts>
        : <Empty size="sm">No variables</Empty>}
    </Group>
    <Group title="Secrets">
      {secrets.length ? <Facts>{secrets.map((secret) => <Fact key={secret.name} label={<Text role="code">{secret.name}</Text>}>{setWords(secret.updatedAt)}</Fact>)}</Facts>
        : <Empty size="sm">No secrets</Empty>}
    </Group>
  </>;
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
  /** The secret being added (`name` absent) or replaced. */
  const [entry, setEntry] = useState<{ name?: string }>();
  const [removing, setRemoving] = useState<string>();
  // One secret's step at a time; why the last failed, or what the typed one lacks, stands under them.
  const step = useAction<'remove' | 'save'>();
  const [problem, setProblem] = useState<string>();
  const pending = Boolean(step.running);
  const held = busy || pending;
  const set = (secret: { name: string; value: string }) => step.run(async () => {
    await onSet(secret);
    setEntry(undefined);
    setRemoving(undefined);
  }, 'save');
  const open = (next: { name?: string } | undefined) => {
    setEntry(next);
    setRemoving(undefined);
    setProblem(undefined);
    step.clear();
  };
  const adding = Boolean(entry && entry.name === undefined);
  return (
    <Field group label="Secrets" help="Setup and preview runs on the team's runners get these. Nobody can read a value back."
      end={<Button icon="plus" disabled={held || adding || secrets.length >= REPOSITORY_SECRET_LIMITS.secrets} onPress={() => open({})}>Add secret</Button>}>
      {secrets.length || adding ? (
        <Group label="Secrets">
          {secrets.length ? (
            <List label="Secrets">
              {secrets.map((secret) => (
                <Row key={secret.name} code name={secret.name} note={setWords(secret.updatedAt)} steps={removing === secret.name ? <>
                  <Button disabled={pending} onPress={() => setRemoving(undefined)}>Cancel</Button>
                  <Button look="danger" state={step.state('remove')} busy="Removing…" disabled={held} onPress={() => void step.run(async () => {
                    await onRemove(secret.name);
                    setRemoving(undefined);
                  }, 'remove')}>Remove secret</Button>
                </> : <>
                  <Button label={`Replace ${secret.name}`} opens={entry?.name === secret.name} disabled={held} onPress={() => open({ name: secret.name })}>Replace</Button>
                  <IconButton icon="close" label={`Remove ${secret.name}`} disabled={held} onPress={() => { open(undefined); setRemoving(secret.name); }} />
                </>}>
                  {entry?.name === secret.name ? (
                    <SecretEntry name={secret.name} held={pending} state={step.state('save')} onCancel={() => open(undefined)}
                      onSave={(value) => set({ name: secret.name, value })} onProblem={setProblem} />
                  ) : null}
                </Row>
              ))}
            </List>
          ) : null}
          {adding ? (
            <SecretEntry held={pending} state={step.state('save')} onCancel={() => open(undefined)}
              onSave={(value, name) => set({ name: name!, value })} onProblem={setProblem} />
          ) : null}
        </Group>
      ) : null}
      {problem ? <Notice>{problem}</Notice> : <ActionError error={step.error} />}
    </Field>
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
    <Stack gap="items">
      <Line fills>
        {name === undefined ? (
          <TextField code label="New secret name" value={typed} disabled={held} placeholder="NAME" autoComplete="off" starts maxLength={REPOSITORY_SECRET_LIMITS.nameLength}
            onKeyDown={keys} onChange={(next) => { setTyped(next); onProblem(undefined); }} />
        ) : null}
        <TextField code type="password" label={`${shown} value`} value={value} disabled={held} placeholder="value" autoComplete="new-password" starts={name !== undefined}
          onKeyDown={keys} onChange={(next) => { setValue(next); onProblem(undefined); }} />
      </Line>
      <Line end={<>
        <Button disabled={held} onPress={onCancel}>Cancel</Button>
        <Button state={state} busy="Saving…" disabled={held} onPress={save}>Save secret</Button>
      </>} />
    </Stack>
  );
}
