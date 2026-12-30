import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { PreviewStatus } from 'previewhost';
import type { ApplicationPreviewSnapshot, PreviewDiagnosis, PreviewProjectFact } from '../../../shared/applicationPreview';
import { DAMAGED_CHECKOUT_KEEPS, missingCheckout } from '../../model/taskAttention';
import type { WorktreeRecord } from '../../../shared/contracts';
import { previewFolderUsage, previewSecretsToResolve, previewStorageToOpen, type PreviewWorktreeAvailability } from '../../model/applicationPreviewPanel';
import type { PreviewConfigurationChange } from '../../model/previewConfigurationChanges';
import { Button } from '../../parts/Button';
import { Menu, type MenuItem } from '../../parts/Menu';
import { basename, CopyPath, expected, message, parentPath, PreviewRunReview, shortenPath } from './previewPresentation';
import { secretUses } from '../../../shared/previewRun';
import { PreviewSecretDialog } from './PreviewSecretDialog';
import { useNotify } from '../NotifyContext';
import { useHost } from '../hostContext';
import { hostWords, serves } from '../../api/hostClient';
import { Card } from '../../parts/Card';
import { Code } from '../../parts/Code';
import { Disclosure } from '../../parts/Disclosure';
import { Fact, Facts } from '../../parts/Facts';
import { FactLine, Line } from '../../parts/Line';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Notice } from '../../parts/Notice';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { State } from '../../parts/State';
import { Text } from '../../parts/Text';

/** What holds the preview can take the focus by its title, when a step leads there. */
interface Attention {
  titleRef: RefObject<HTMLHeadingElement | null>;
}

/** The worktree is gone, broken or not yet created: the block carries the consent the restore needs. The primary is in the status row. */
export function PreviewWorktreeBlock({ worktree, availability, titleRef }: { worktree?: WorktreeRecord; availability: Exclude<PreviewWorktreeAvailability, { state: 'available' }> } & Attention) {
  const commit = (worktree?.headSha ?? worktree?.baseSha)?.slice(0, 7);
  const external = availability.state !== 'absent' && availability.external;
  const failed = availability.state === 'failed';
  const kind = availability.state === 'absent' ? 'Worktree not prepared' : external ? 'Checkout unavailable' : failed ? 'Worktree setup failed' : missingCheckout(availability.damaged);
  const summary = availability.state === 'absent'
    ? 'The preview runs in the task’s own copy of the repository.'
    : external
      ? 'Its folder moved or was deleted. Reconnecting copies and changes nothing.'
      : availability.damaged ? `${worktree?.error} ${DAMAGED_CHECKOUT_KEEPS}`
      : `${failed && worktree?.error ? `${worktree.error.replace(/\.?$/, '.')} ` : ''}Uncommitted changes${failed ? '' : ', such as a new preview.yaml,'} cannot be restored. Git hooks in this repository can run.`;
  return (
    <Card title={kind} titleRef={titleRef} place={worktree ? `${worktree.branchName}${commit ? ` at ${commit}` : ''}` : undefined} note={summary}>
      {worktree ? (
        <Disclosure label="Details"><Facts wraps>
          <Fact label="Branch"><Text role="code">{worktree.branchName}</Text></Fact>
          <Fact label="Base"><Text role="code">{worktree.baseRef ?? 'Detached HEAD'} @ {worktree.baseSha.slice(0, 12)}</Text></Fact>
          {worktree.headSha ? <Fact label="Commit"><Text role="code">{worktree.headSha.slice(0, 12)}</Text></Fact> : null}
          <Fact label="Folder"><Text role="code">{worktree.worktreePath}</Text></Fact>
        </Facts></Disclosure>
      ) : null}
    </Card>
  );
}

/** Only what blocks a start, each as one row with its own control. */
export function PreviewRequirementsBlock({ taskId, requirements, status, busy, held, run, onEditFile, secretReferences, onSecretReferences, refresh, titleRef }: {
  taskId: string;
  requirements: NonNullable<ApplicationPreviewSnapshot['requirements']>;
  status?: PreviewStatus;
  busy: boolean;
  /** Why the panel's steps wait, such as a runner that is away. */
  held?: string;
  run(action: () => Promise<unknown>): Promise<void>;
  onEditFile(): void;
  /** References the secret form is open for; an empty list opens the storage unlock. */
  secretReferences?: string[];
  onSecretReferences(references: string[] | undefined): void;
  refresh(): void;
} & Attention) {
  const { ops, native, facts, previewSecrets } = useHost();
  // A folder of the person's own machine, and the keystore, are This computer's: elsewhere
  // a requirement is said, and resolved where the host is.
  const connectsFolders = serves(facts, 'connectApplicationPreviewSource');
  const notify = useNotify();
  const [chosenFolders, setChosenFolders] = useState<Record<string, string>>({});
  const [allSecrets, setAllSecrets] = useState(false);
  // "Add all values" decides the form once: saving one value makes it available on the next poll,
  // and the form must keep stepping through the list it opened with.
  const [sequenceFor, setSequenceFor] = useState<string>();
  const folders = new Map<string, { source: (typeof requirements.sources)[number]; services: string[] }>();
  for (const source of requirements.sources) {
    if (source.connected) continue;
    const key = `${source.declaration}\0${source.directory}`;
    const group = folders.get(key);
    if (group) group.services.push(source.service);
    else folders.set(key, { source, services: [source.service] });
  }
  const spec = requirements.description?.spec;
  const typeOf = (service: string) => (spec?.type === 'environment' ? spec.services[service]?.type : spec?.type);
  // A secret the task's repository record lends at the start holds nothing up.
  const unavailable = previewSecretsToResolve(requirements.secrets);
  const storage = requirements.storage;
  const storageNeeds = previewStorageToOpen(requirements);
  const storageFor = [
    ...(storage && storage.state !== 'unlocked' && storage.services.length ? ['database credentials'] : []),
    ...unavailable.filter((secret) => secret.availability !== 'missing').map((secret) => secret.id)
  ];
  const storageSecrets = storageFor.filter((item) => item.includes('/')).length;
  const storageUses = [
    ...(storageFor.length > storageSecrets ? ['database credentials'] : []),
    ...(storageSecrets ? [`${storageSecrets} ${storageSecrets === 1 ? 'secret' : 'secrets'}`] : [])
  ].join(' and ');
  const missingSecrets = unavailable.filter((secret) => secret.availability === 'missing');
  const prerequisites = requirements.description?.prerequisites ?? [];
  const missingTools = prerequisites.filter((item) => item.status === 'missing');
  const unverified = prerequisites.filter((item) => item.status !== 'missing');
  const openSecret = secretReferences?.length === 1 ? secretReferences[0] : undefined;
  const inlineSecret = secretReferences && (secretReferences.length === 0
    ? storageNeeds
    : !!openSecret && missingSecrets.some((secret) => secret.id === openSecret));
  // Several missing values are entered one after another in one form.
  const sequence = !!secretReferences && secretReferences.length > 1 && secretReferences.join('\0') === sequenceFor;
  const shownSecrets = allSecrets || missingSecrets.findIndex((secret) => secret.id === openSecret) >= 4 ? missingSecrets : missingSecrets.slice(0, 4);
  const offersConnect = [...folders.values()].some(({ source }) => !source.missing || chosenFolders[`${source.service}:${source.declaration}`]);
  const secretForm = secretReferences ? (
    <PreviewSecretDialog
      key={secretReferences.join('\0')}
      inline
      sequence={sequence}
      references={secretReferences}
      recipients={Object.fromEntries(requirements.secrets.map((secret) => [secret.id, secret.bindings.map((binding) => `${binding.key} in ${binding.service ?? 'the application'}`)]))}
      labels={Object.fromEntries(requirements.secrets.map((secret) => [secret.id, [...new Set(secret.bindings.map((binding) => binding.key))].join(', ')]))}
      onClose={() => {
        onSecretReferences(undefined);
        refresh();
      }}
      onSaved={() => {
        // The row leaves the block; when it was the last one, the toast is the only confirmation.
        notify(secretReferences.length === 0 ? 'Secrets unlocked' : secretReferences.length === 1 ? 'Secret saved' : 'Secrets saved', 'success');
        onSecretReferences(undefined);
        refresh();
      }}
    />
  ) : null;
  return (
    <Card title="Before this runs" titleRef={titleRef}>
      {folders.size ? (
        <Section title="Folders">
          <List>
            {[...folders.values()].map(({ source, services }) => {
              const key = `${source.service}:${source.declaration}`;
              const directory = chosenFolders[key] ?? source.directory;
              const missing = source.missing && !chosenFolders[key];
              const usage = <Text title={services.join(', ')}>{previewFolderUsage(services, typeOf)}</Text>;
              return (
                <Row
                  key={key}
                  code
                  // Where folders are not connected here, the row names the folder as the file does: its host keeps where it is.
                  name={connectsFolders ? <Text title={directory}>{basename(directory)}</Text> : source.declaration}
                  note={<FactLine facts={connectsFolders
                    ? [`${missing ? 'Not found in ' : 'In '}${shortenPath(parentPath(directory))}`, usage]
                    : [...(missing ? ['Not found'] : []), usage]} />}
                  steps={
                    !connectsFolders || (missing && facts.server) ? undefined : missing ? (
                      <Button held={held} disabled={busy} onPress={() =>
                          void run(async () => {
                            const selected = await native.chooseRepositoryFolder();
                            if (selected) setChosenFolders((value) => ({ ...value, [key]: selected }));
                          })
                        }>Choose folder</Button>
                    ) : (
                      <Button held={held} disabled={busy} onPress={() =>
                          void run(() => ops.connectApplicationPreviewSource({ taskId, service: source.service, directory, expected: expected(status) }))
                        }>Connect</Button>
                    )
                  }
                />
              );
            })}
          </List>
          {offersConnect && connectsFolders ? <Text role="note" block>Preview commands can change files in these folders until Task Monki quits.</Text> : null}
          {!connectsFolders && [...folders.values()].some(({ source }) => source.outsideWorktree) ? (
            <Text role="note" block>{facts.name} runs no preview from a folder outside the task’s worktree.</Text>
          ) : null}
        </Section>
      ) : null}
      {storageNeeds || missingSecrets.length ? (
        <Section title="Secrets" steps={missingSecrets.length >= 2 && !storageNeeds && previewSecrets ? (
          <Button opens={sequence} onPress={() => {
              const references = missingSecrets.map((secret) => secret.id);
              setSequenceFor(references.join('\0'));
              onSecretReferences(references);
            }}>Add all values</Button>
        ) : undefined}>
          <List>
            {storageNeeds ? (
              <Row
                name="Secrets storage"
                end={<Text role="note" title={storageFor.length ? `Needed for ${storageFor.join(', ')}` : undefined}>{storageNeeds === 'new' ? `Not set up on ${hostWords(facts)}` : 'Locked'}{storageUses ? `, needed for ${storageUses}` : ''}</Text>}
                steps={previewSecrets ? <Button onPress={() => onSecretReferences([])}>{storageNeeds === 'new' ? 'Set up' : 'Unlock'}</Button> : undefined}
              >
                {secretReferences?.length === 0 ? secretForm : null}
              </Row>
            ) : null}
            {shownSecrets.map((secret) => (
              <Row
                key={secret.id}
                code
                name={<Text title={secret.id}>{secret.id}</Text>}
                end={secretUses(secret.bindings)}
                steps={previewSecrets ? <Button label={`Add value for ${secret.id}`} opens={openSecret === secret.id} onPress={() => onSecretReferences([secret.id])}>Add</Button> : undefined}
              >
                {openSecret === secret.id && inlineSecret ? secretForm : null}
              </Row>
            ))}
          </List>
          {!previewSecrets && missingSecrets.length ? <Text role="note" block>An owner or admin adds missing secrets in Settings, in the repository’s setup.</Text> : null}
          {shownSecrets.length < missingSecrets.length ? (
            <Text role="note" block><Link onPress={() => setAllSecrets(true)}>{`Show ${missingSecrets.length - shownSecrets.length} more`}</Link></Text>
          ) : null}
          {secretReferences && !inlineSecret ? secretForm : null}
        </Section>
      ) : secretReferences && !inlineSecret ? secretForm : null}
      {requirements.connections.length ? (
        <Section title="Connections">
          <List>
            {requirements.connections.map((service) => (
              <Row key={service} name={service} end="Needs its address" steps={<Button held={held} disabled={busy} onPress={onEditFile}>Set address</Button>} />
            ))}
          </List>
        </Section>
      ) : null}
      {missingTools.length ? (
        <Section title="Tools">
          <Facts wraps>{missingTools.map((item, i) => <Fact key={i} label={item.service ?? item.requirement}>{item.message}</Fact>)}</Facts>
        </Section>
      ) : null}
      {unverified.length ? (
        <Disclosure label={`${unverified.length} ${unverified.length === 1 ? 'check' : 'checks'} at the start`}>
          <Facts wraps>{unverified.map((item, i) => <Fact key={i} label={item.service ?? item.requirement}>{item.message}</Fact>)}</Facts>
        </Disclosure>
      ) : null}
    </Card>
  );
}

/** The one explicit approval, bound to this attempt: what runs, where, and what a restart rewrites while something is live. */
export function PreviewRunApprovalBlock({ review, restart, projectDirectory, busy, held, changes, onViewChanges, titleRef }: {
  review: NonNullable<ApplicationPreviewSnapshot['approval'] | ApplicationPreviewSnapshot['restartReview']>;
  restart: boolean;
  projectDirectory?: string;
  busy: boolean;
  /** Why the panel's steps wait, such as a runner that is away. */
  held?: string;
  /** Service-level changes since the serving run started; absent when the texts cannot be compared. */
  changes?: PreviewConfigurationChange[];
  onViewChanges(): void;
} & Attention) {
  const affected = review.affected ?? [];
  const everything = <PreviewRunReview description={review.description} projectDirectory={projectDirectory} />;
  const view = <Button held={held} disabled={busy} onPress={onViewChanges}>View changes</Button>;
  return (
    <Card title={restart ? 'Approve this restart' : 'Approve this run'} titleRef={titleRef} note={restart ? 'The app stops until the new version is ready.' : undefined} steps={restart && !changes ? view : undefined}>
      {restart && changes ? (
        <Section title="Changes" steps={view}>
          {changes.length
            ? <Facts wraps>{changes.map((change, i) => <Fact key={i} label={change.service} note={change.concealed ? 'The value is not shown.' : undefined}>{change.change}</Fact>)}</Facts>
            : <Text role="note" block>Only comments or formatting changed.</Text>}
        </Section>
      ) : null}
      {affected.length ? (
        <Section title="Changes files in your folders">
          <List>
            {affected.map((row) => (
              <Row key={row.job} name={row.job} note={`Shared with ${row.previews.join(', ')}. This step can change files they use.`}
                end={<Text role="code" tone="quiet" lines={1} title={row.directory}>{shortenPath(row.directory)}</Text>} steps={<CopyPath path={row.directory} />} />
            ))}
          </List>
        </Section>
      ) : null}
      {restart ? <Disclosure label="Everything that will run">{everything}</Disclosure> : everything}
    </Card>
  );
}

/** What failed, from the evidence, with the recommended next step first. */
export function PreviewDiagnosisBlock({ diagnosis, meta, primary, secondary, more, held, onOpenLogs, titleRef }: {
  diagnosis: Omit<PreviewDiagnosis, 'command'>;
  meta: string;
  /** Why the panel's steps wait, such as a runner that is away. */
  held?: string;
  /** The recovery, where the reader may recover the preview; other readers only read why. */
  primary?: { label: string; onSelect(): void; disabled?: boolean; disabledReason?: string };
  secondary?: { label: string; onSelect(): void; disabled?: boolean; disabledReason?: string };
  more?: MenuItem[];
  onOpenLogs(): void;
} & Attention) {
  const logs = <Button onPress={onOpenLogs}>Open in Logs</Button>;
  return (
    <Card
      label={`${diagnosis.service ?? 'Application'} failed`}
      place={<FactLine facts={[<State tone="failed">{diagnosis.service ?? 'Application'} failed</State>, meta]} />}
      title={diagnosis.title}
      titleRef={titleRef}
      note={diagnosis.summary}
      steps={primary ? (
        <>
          <Button held={primary.disabled ? held ?? primary.disabledReason : undefined} disabled={primary.disabled} onPress={primary.onSelect}>{primary.label}</Button>
          {secondary ? <Button held={secondary.disabled ? held ?? secondary.disabledReason : undefined} disabled={secondary.disabled} onPress={secondary.onSelect}>{secondary.label}</Button> : null}
          {more?.length ? <Menu look="chip" label="More steps" trigger="More" items={more} /> : null}
        </>
      ) : undefined}
    >
      {diagnosis.excerpt ? (
        <Section title="Last output" steps={logs}>
          <Code from="end" label={diagnosis.service ? `Last output from ${diagnosis.service}` : 'Last output'}>{diagnosis.excerpt}</Code>
        </Section>
      ) : null}
      <Disclosure label="Details">
        <Facts wraps>
          <Fact label="Error">{diagnosis.observed}</Fact>
          <Fact label="Check">{diagnosis.unknown}</Fact>
        </Facts>
        {diagnosis.excerpt ? null : <Line>{logs}</Line>}
      </Disclosure>
    </Card>
  );
}

/** What the project files say, before anything runs. */
export function PreviewProjectFacts({ taskId, lead }: { taskId: string; lead: ReactNode }) {
  const { ops } = useHost();
  const [facts, setFacts] = useState<PreviewProjectFact[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    ops.inspectApplicationPreviewSetup({ taskId }).then(
      (setup) => {
        if (!disposed) setFacts(setup.facts);
      },
      (cause) => {
        if (!disposed) setError(message(cause));
      }
    );
    return () => {
      disposed = true;
    };
  }, [taskId]);
  return (
    <Stack>
      <Text tone="quiet" block>{lead}</Text>
      {facts?.length ? (
        <Section title="From the project files">
          <Facts wraps>{facts.map((fact, i) => <Fact key={i} label={fact.label}><FactLine facts={[fact.detail, <Text role="code" tone="quiet">{fact.source}</Text>]} /></Fact>)}</Facts>
        </Section>
      ) : null}
      {error ? <Notice>{`The project files could not be read: ${error}`}</Notice> : null}
    </Stack>
  );
}
