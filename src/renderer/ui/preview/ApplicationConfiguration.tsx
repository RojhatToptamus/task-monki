import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { PreviewConfigurationFile } from '../../../shared/applicationPreview';
import {
  configurationDiff,
  configurationOverview,
  editableFields,
  environmentValue,
  folderLabel,
  formatCommand,
  needsAddress,
  parseCommand,
  readConfiguration,
  removeEnvironmentBinding,
  renameEnvironmentBinding,
  setEntryField,
  setEnvironmentBinding,
  waitsForManagedData,
  type ConfigurationEntry,
  type ConfigurationOverview,
  type EnvironmentBinding,
  type EnvironmentKind
} from '../../model/previewConfigurationModel';
import { TextField } from '../../parts/TextField';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { Menu } from '../../parts/Menu';
import { Columns } from '../../parts/Columns';
import { Diff } from '../../parts/Diff';
import { Empty } from '../../parts/Empty';
import { Fact, Facts } from '../../parts/Facts';
import { FactLine, Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { Steps } from '../../parts/steps';
import { Text } from '../../parts/Text';
import { shortenPath } from './previewPresentation';
import { commandText, serviceTypeLabel } from '../../../shared/previewRun';
import { Select } from '../../parts/Select';
import { Field, FieldError } from '../../parts/Field';
import { Notice } from '../../parts/Notice';
import { Segmented } from '../../parts/Segmented';

export interface PreviewEditorDraft {
  original?: PreviewConfigurationFile;
  text: string;
  draftId?: string;
}
export type ConfigurationView = 'Configuration' | 'YAML' | 'Changes';

/** The configuration file: grouped entries edited in place, the text, and the changes against what runs. Save lives in the status row. */
export function ApplicationConfiguration({ draft, previous, view, onView, onChange, onSave, busy }: {
  draft: PreviewEditorDraft;
  previous?: PreviewConfigurationFile;
  view: ConfigurationView;
  onView(view: ConfigurationView): void;
  onChange(text: string): void;
  onSave(): void;
  busy: boolean;
}) {
  const entries = useMemo(() => readConfiguration(draft.text), [draft.text]);
  const overview = useMemo(() => (entries ? configurationOverview(entries) : undefined), [entries]);
  // An external service without an address cannot start, so its editor opens first.
  const [expanded, setExpanded] = useState(() => entries?.find(needsAddress)?.id);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const original =
    draft.draftId || draft.text !== draft.original?.text
      ? (draft.original?.text ?? '')
      : (previous?.text ?? draft.original?.text ?? '');
  const changed = original !== draft.text;
  const changes = useMemo(() => (view === 'Changes' && changed ? configurationDiff(original, draft.text) : []), [view, changed, original, draft.text]);
  const state = draft.draftId
    ? draft.original ? 'proposed' : 'proposed new file'
    : draft.text !== draft.original?.text ? (draft.original ? 'unsaved' : 'new file') : undefined;
  const toggle = (next: ConfigurationView) => onView(view === next ? 'Configuration' : next);
  const collapse = (id: string) => {
    setExpanded(undefined);
    rows.current.get(id)?.querySelector('button')?.focus();
  };
  return (
    <Stack fills={view === 'YAML'}>
      <Line tools end={<>
        {changed || view === 'Changes' ? <Button pressed={view === 'Changes'} onPress={() => toggle('Changes')}>Changes</Button> : null}
        <Button pressed={view === 'YAML'} onPress={() => toggle('YAML')}>YAML</Button>
      </>}>
        <Text role="name">{draft.original?.name ?? 'preview.yaml'}</Text>
        {state ? <Text role="note">{state}</Text> : null}
      </Line>
      {view === 'YAML' ? (
        <TextField code lines={12} label="Preview YAML" value={draft.text} disabled={busy} onChange={onChange}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 's') {
              event.preventDefault();
              onSave();
            }
            if (event.key === 'Tab' && !event.shiftKey) {
              event.preventDefault();
              const input = event.currentTarget;
              const start = input.selectionStart ?? 0;
              onChange(draft.text.slice(0, start) + '  ' + draft.text.slice(input.selectionEnd ?? start));
              requestAnimationFrame(() => {
                input.selectionStart = input.selectionEnd = start + 2;
              });
            }
          }} />
      ) : view === 'Changes' ? (
        changed ? <Diff label="Configuration changes" lines={changes} /> : <Empty>No changes</Empty>
      ) : !entries || !overview ? (
        <Empty live action={<Button onPress={() => onView('YAML')}>Open YAML</Button>}>The file has an error</Empty>
      ) : (
        <ConfigurationGroups
          overview={overview}
          entry={(entry) => !hasEditor(entry) ? <EntryRow key={entry.id} entry={entry} /> : (
            <EntryRow
              key={entry.id}
              entry={entry}
              expanded={expanded === entry.id}
              rowRef={(element) => {
                if (element) rows.current.set(entry.id, element);
                else rows.current.delete(entry.id);
              }}
              onToggle={() => setExpanded(expanded === entry.id ? undefined : entry.id)}
            >
              {expanded === entry.id ? (
                <EntryEditor
                  entry={entry}
                  entries={entries}
                  text={draft.text}
                  busy={busy}
                  onChange={onChange}
                  onYaml={() => onView('YAML')}
                  onDone={() => collapse(entry.id)}
                />
              ) : null}
            </EntryRow>
          )}
        />
      )}
    </Stack>
  );
}

const hasEditor = (entry: ConfigurationEntry) => entry.other.length > 0 || Object.values(editableFields(entry)).some(Boolean);

/** Services, databases, setup steps, then where they run and which secrets they read. Empty groups are left out. */
export function ConfigurationGroups({ overview, projectDirectory, entry, folderEnd }: {
  overview: ConfigurationOverview;
  projectDirectory?: string;
  entry(entry: ConfigurationEntry): ReactNode;
  folderEnd?(path: string): ReactNode;
}) {
  const group = (name: string, rows: ReactNode[]) => (rows.length ? <Section title={name}><List>{rows}</List></Section> : null);
  return (
    <Stack>
      {group('Services', overview.services.map(entry))}
      {group('Databases', overview.databases.map(entry))}
      {group('Setup steps', overview.steps.map(entry))}
      {group('Folders', overview.folders.map((folder) => {
        const named = folderLabel(folder.path, projectDirectory);
        const shown = shortenPath(folder.path);
        const used = folder.entries.join(', ');
        return (
          <Row key={folder.path} code={!named.root}
            name={named.root ? 'Task worktree' : <FactLine facts={[named.name, ...(shown !== named.name ? [<Text tone="quiet" title={folder.path}>{shown}</Text>] : [])]} />}
            note={<Text title={used}>{used}</Text>} steps={folderEnd?.(folder.path)} />
        );
      }))}
      {group('Secrets', overview.secrets.map((secret) => (
        <Row key={secret.id} code name={secret.id} note={secret.uses.map((use) => `${use.key} in ${use.entry}`).join(', ')} />
      )))}
    </Stack>
  );
}

function entrySummary(entry: ConfigurationEntry): ReactNode {
  const node = entry.node;
  const value = (scalar: unknown) =>
    typeof scalar === 'string' ? scalar : scalar && typeof scalar === 'object' ? Object.entries(scalar).map(([key, item]) => `${key} ${String(item)}`).join(', ') : undefined;
  if (entry.command?.length) return <Text role="code">{commandText(entry.command)}</Text>;
  if (entry.type === 'postgres' || entry.type === 'redis') return 'Managed by Preview, data kept after Stop';
  const text =
    entry.type === 'static' ? entry.folder
      : entry.type === 'external-tcp' ? `${String(node.host ?? '127.0.0.1')}:${String(node.port ?? '')}`
      : entry.type === 'preview' ? [node.name, node.service].filter(Boolean).map(String).join(' ')
      : entry.type === 'compose' ? (typeof node.image === 'string' ? node.image : Array.isArray(node.files) ? node.files.join(', ') : undefined)
      : value(node.url);
  return text ? <Text role="code">{text}</Text> : node.url === undefined && ['attach', 'external-postgres', 'external-redis'].includes(entry.type) ? 'Address required' : null;
}

function entryMeta(entry: ConfigurationEntry, projectDirectory?: string): string {
  const folder = entry.folder !== undefined && entry.type !== 'static' ? folderLabel(entry.folder, projectDirectory) : undefined;
  return [
    folder && !folder.root ? folder.name : undefined,
    entry.dependsOn.length ? `after ${entry.dependsOn.join(', ')}` : undefined,
    entry.run ? (entry.run === 'once' ? 'once' : 'every start') : undefined
  ]
    .filter(Boolean)
    .join(', ');
}

/** Name and type, then what it runs. The whole row opens its editor when it has one, whose fields then say the rest. */
export function EntryRow({ entry, projectDirectory, state, expanded, onToggle, rowRef, children }: {
  entry: ConfigurationEntry;
  projectDirectory?: string;
  /** What became of it, for a run that already happened. */
  state?: ReactNode;
  expanded?: boolean;
  onToggle?(): void;
  rowRef?(element: HTMLLIElement | null): void;
  children?: ReactNode;
}) {
  const meta = entryMeta(entry, projectDirectory);
  return (
    <Row
      ref={rowRef}
      name={<FactLine facts={[entry.id, <Text role="note">{serviceTypeLabel(entry.type)}</Text>]} />}
      note={expanded ? undefined : entrySummary(entry)}
      end={expanded || !(meta || state) ? undefined : <>{meta ? <Text role="note" lines={1} title={meta}>{meta}</Text> : null}{state}</>}
      {...(onToggle ? { opens: Boolean(expanded), onPress: onToggle } : {})}
    >
      {children}
    </Row>
  );
}

const ONCE_NEEDS = 'Once needs this step to start after a managed database.';

/** Typed fields for one entry, written straight into the draft text. */
function EntryEditor({ entry, entries, text, busy, onChange, onYaml, onDone }: {
  entry: ConfigurationEntry;
  entries: ConfigurationEntry[];
  text: string;
  busy: boolean;
  onChange(text: string): void;
  onYaml(): void;
  onDone(): void;
}) {
  const fields = editableFields(entry);
  const [error, setError] = useState<string>();
  const write = (change: () => string) => {
    try {
      onChange(change());
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The change could not be written.');
    }
  };
  const field = (field: string, value: unknown) => write(() => setEntryField(text, entry.path, field, value));
  const others = entries.filter((item) => item.id !== entry.id && item.path.length > 0);
  const once = waitsForManagedData(entry, entries);
  const onKeyDown = (event: KeyboardEvent) => {
    // An open menu or select consumes its own Escape first.
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onDone();
  };
  return (
    <Stack label={`Edit ${entry.id}`} onKeyDown={onKeyDown}>
      {fields.command ? <CommandField command={entry.command ?? []} busy={busy} onCommit={(command) => field('command', command)} /> : null}
      <Columns kind="grid">
        {fields.address ? (
          <AddressField
            address={entry.address}
            secrets={fields.address === 'reference'}
            placeholder={fields.address === 'url' ? 'http://127.0.0.1:8000' : 'postgres://…'}
            busy={busy}
            onValue={(kind, value) => field('url', value ? environmentValue(kind, value) : undefined)}
          />
        ) : null}
        {fields.folder ? (
          <Field label="Folder"><TextField code disabled={busy} value={entry.folder ?? ''} placeholder="." onChange={(folder) => field(fields.folder!, folder)} /></Field>
        ) : null}
        {fields.dependsOn ? (
          <Field label="Starts after">
            <Menu
              look="field"
              align="start"
              closeOnSelect={false}
              disabled={busy || !others.length}
              label={`Starts after: ${entry.dependsOn.join(', ') || 'nothing'}`}
              trigger={entry.dependsOn.join(', ') || 'Nothing'}
              items={others.map((other) => ({
                id: other.id,
                label: other.id,
                meta: serviceTypeLabel(other.type),
                pressed: entry.dependsOn.includes(other.id),
                onSelect: () => {
                  const next = entry.dependsOn.includes(other.id) ? entry.dependsOn.filter((item) => item !== other.id) : [...entry.dependsOn, other.id];
                  field('dependsOn', next.length ? next : undefined);
                }
              }))}
            />
          </Field>
        ) : null}
        {fields.run ? (
          <Field label="Repeat" help={once ? undefined : ONCE_NEEDS}>
            <Segmented value={entry.run} disabled={busy} onChange={(value) => field('run', value)} options={[
              { value: 'always', label: 'Every start' },
              { value: 'once', label: 'Once', ...(once || entry.run === 'once' ? {} : { held: ONCE_NEEDS }) }
            ]} />
          </Field>
        ) : null}
        {fields.readyPath ? (
          <Field label="Readiness path"><TextField code disabled={busy} value={entry.readyPath ?? ''} placeholder="/" onChange={(path) => field('readyPath', path || undefined)} /></Field>
        ) : null}
      </Columns>
      {fields.environment ? (
        <EnvironmentFields
          entry={entry}
          // Only entries that listen have an address; steps and workers do not.
          entries={others.filter((item) => item.type !== 'job' && item.type !== 'worker')}
          text={text}
          busy={busy}
          write={write}
        />
      ) : null}
      {entry.other.length ? (
        <Section title="Also set" steps={<Button onPress={onYaml}>Edit in YAML</Button>}>
          <Facts>{entry.other.map(([key, value]) => <Fact key={key} label={key}><Text role="code">{typeof value === 'string' ? value : JSON.stringify(value)}</Text></Fact>)}</Facts>
        </Section>
      ) : null}
      <Notice>{error}</Notice>
      <Steps><Button onPress={onDone}>Done</Button></Steps>
    </Stack>
  );
}

/** Where an external service listens. A database address can stay in secret storage as a reference. */
function AddressField({ address, secrets, placeholder, busy, onValue }: {
  address?: EnvironmentBinding;
  secrets: boolean;
  placeholder: string;
  busy: boolean;
  onValue(kind: 'text' | 'secret', value: string): void;
}) {
  // A database address usually carries credentials, so an empty one starts as a secret reference.
  const [chosen, setChosen] = useState<'text' | 'secret'>(address?.kind === 'text' || !secrets ? 'text' : 'secret');
  const kind = address?.kind === 'secret' || address?.kind === 'text' ? address.kind : chosen;
  if (address?.kind === 'other') return <Field label="Address"><TextField code readOnly value={address.value} /></Field>;
  const input = (
    <TextField code disabled={busy} value={address?.value ?? ''} placeholder={kind === 'secret' ? 'project/dev/database-url' : placeholder} onChange={(value) => onValue(kind, value)} />
  );
  if (!secrets) return <Field label="Address">{input}</Field>;
  return (
    <Field label="Address"><Line fills>
      <Select
        label="Address kind"
        disabled={busy}
        value={kind}
        options={(['secret', 'text'] as const).map((value) => ({ value, label: KIND_LABELS[value] }))}
        onChange={(next) => {
          setChosen(next);
          if (address?.value) onValue(next, address.value);
        }}
      />
      {input}
    </Line></Field>
  );
}

/**
 * A command is parsed into arguments, so it is written when the person leaves the field or
 * presses Enter: a half-typed quote would otherwise turn into a broken argument list mid-word.
 */
function CommandField({ command, busy, onCommit }: { command: string[]; busy: boolean; onCommit(command: string[]): void }) {
  const formatted = formatCommand(command);
  const [value, setValue] = useState(formatted);
  const [source, setSource] = useState(formatted);
  const [error, setError] = useState<string>();
  if (source !== formatted) {
    setSource(formatted);
    setValue(formatted);
    setError(undefined);
  }
  const commit = () => {
    const parsed = parseCommand(value);
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }
    setError(undefined);
    if (formatCommand(parsed.command) !== formatted) onCommit(parsed.command);
  };
  return (
    <Field label="Command" error={error}>
      <TextField code disabled={busy} value={value}
        onChange={(next) => {
          setValue(next);
          if (error) setError(undefined);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape' && value !== formatted) {
            event.preventDefault();
            setValue(formatted);
            setError(undefined);
          }
        }}
      />
    </Field>
  );
}

const KIND_LABELS: Record<EnvironmentKind, string> = { text: 'Text', secret: 'Secret', service: 'Service address', other: 'Other' };

interface PendingBinding {
  kind: Exclude<EnvironmentKind, 'other'>;
  value: string;
}

/** Key, kind and value per variable; secret values never enter the file, only their reference. */
function EnvironmentFields({ entry, entries, text, busy, write }: {
  entry: ConfigurationEntry;
  entries: ConfigurationEntry[];
  text: string;
  busy: boolean;
  write(change: () => string): void;
}) {
  const [pending, setPending] = useState<PendingBinding>();
  const keys = entry.environment.map((binding) => binding.key);
  const set = (key: string, kind: Exclude<EnvironmentKind, 'other'>, value: string) =>
    write(() => setEnvironmentBinding(text, entry.path, key, environmentValue(kind, value)));
  const valueFor = (kind: Exclude<EnvironmentKind, 'other'>) => (kind === 'service' ? (entries[0]?.id ?? '') : '');
  // The new variable is the last row of the same list, so writing it keeps focus where the person is.
  const rows: Array<{ binding: EnvironmentBinding; added: boolean }> = [
    ...entry.environment.map((binding) => ({ binding, added: false })),
    ...(pending ? [{ binding: { key: '', kind: pending.kind, value: pending.value }, added: true }] : [])
  ];
  return (
    <Section title="Environment" steps={<Button icon="plus" disabled={busy || !!pending} onPress={() => setPending({ kind: 'text', value: '' })}>Add variable</Button>}>
      {rows.length ? (
        <Stack gap="lines" list label="Environment">
          {rows.map(({ binding, added }, index) => {
            const name = added ? 'New variable' : binding.key;
            return (
              // Rows are keyed by position so a rename keeps focus in the field being edited.
              <Line fills wraps key={index}>
                <KeyField
                  value={binding.key}
                  label={`${name} name`}
                  autoFocus={added}
                  busy={busy}
                  taken={keys.filter((key) => key !== binding.key)}
                  onCommit={(key) => {
                    if (!added) return write(() => renameEnvironmentBinding(text, entry.path, binding.key, key));
                    set(key, pending!.kind, pending!.value);
                    setPending(undefined);
                  }}
                />
                <Select<EnvironmentKind>
                  label={`${name} kind`}
                  disabled={busy}
                  value={binding.kind}
                  options={[
                    ...(['text', 'secret', 'service'] as const).map((value) => ({ value, label: KIND_LABELS[value] })),
                    ...(binding.kind === 'other' ? [{ value: 'other' as const, label: KIND_LABELS.other }] : [])
                  ]}
                  onChange={(kind) => {
                    if (kind === 'other') return;
                    if (added) setPending({ kind, value: valueFor(kind) });
                    else set(binding.key, kind, valueFor(kind));
                  }}
                />
                <BindingValue
                  name={name}
                  binding={binding}
                  entries={entries}
                  busy={busy}
                  onValue={(value) => {
                    if (added) setPending({ kind: pending!.kind, value });
                    else if (binding.kind !== 'other') set(binding.key, binding.kind, value);
                  }}
                />
                <IconButton icon="close" label={`Remove ${name}`} disabled={busy} onPress={() => (added ? setPending(undefined) : write(() => removeEnvironmentBinding(text, entry.path, binding.key)))} />
              </Line>
            );
          })}
        </Stack>
      ) : null}
    </Section>
  );
}

/** A variable name is the map key, so it is written on Enter or when leaving the field, never half-typed. */
function KeyField({ value, label, taken, busy, autoFocus, onCommit }: { value: string; label: string; taken: string[]; busy: boolean; autoFocus?: boolean; onCommit(key: string): void }) {
  const id = useId();
  const [key, setKey] = useState(value);
  const [source, setSource] = useState(value);
  const [error, setError] = useState<string>();
  if (source !== value) {
    setSource(value);
    setKey(value);
    setError(undefined);
  }
  const commit = (explicit: boolean) => {
    const next = key.trim();
    if (!next) {
      if (explicit || value) setError('Enter a name.');
      return;
    }
    if (next === value) return;
    if (taken.includes(next)) {
      setError(`${next} is already set.`);
      return;
    }
    setError(undefined);
    onCommit(next);
  };
  return (
    <Stack gap="lines">
      <TextField code label={label} placeholder="NAME" starts={autoFocus} disabled={busy} value={key} invalid={Boolean(error)} describedBy={error ? id : undefined}
        onChange={(next) => {
          setKey(next);
          if (error) setError(undefined);
        }}
        onBlur={() => commit(false)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(true);
          }
        }}
      />
      <FieldError id={id}>{error}</FieldError>
    </Stack>
  );
}

function BindingValue({ name, binding, entries, busy, onValue }: { name: string; binding: EnvironmentBinding; entries: ConfigurationEntry[]; busy: boolean; onValue(value: string): void }) {
  if (binding.kind === 'other')
    return <TextField code readOnly label={`${name} value`} value={binding.value} />;
  if (binding.kind === 'service') {
    const options = entries.some((entry) => entry.id === binding.value) || !binding.value ? entries.map((entry) => entry.id) : [binding.value, ...entries.map((entry) => entry.id)];
    return (
      <Select label={`${name} service`} fills disabled={busy} value={binding.value} options={options.map((option) => ({ value: option, label: option }))} onChange={onValue} />
    );
  }
  return (
    <TextField code label={binding.kind === 'secret' ? `${name} secret reference` : `${name} value`} placeholder={binding.kind === 'secret' ? 'project/dev/name' : undefined}
      disabled={busy} value={binding.value} onChange={onValue} />
  );
}
