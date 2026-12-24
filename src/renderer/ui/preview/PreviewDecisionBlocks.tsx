import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { PreviewStatus } from 'previewhost';
import type { ApplicationPreviewSnapshot, PreviewDiagnosis, PreviewProjectFact } from '../../../shared/applicationPreview';
import type { WorktreeRecord } from '../../../shared/contracts';
import { previewFolderUsage, previewSecretsToResolve, type PreviewWorktreeAvailability } from '../../model/applicationPreviewPanel';
import type { PreviewConfigurationChange } from '../../model/previewConfigurationChanges';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { DecisionBlock } from '../DecisionBlock';
import { basename, CopyPath, DisclosureSummary, expected, GroupLabel, message, parentPath, PreviewRunReview, Row, shortenPath } from './previewPresentation';
import { PreviewSecretDialog } from './PreviewSecretDialog';
import { useNotify } from '../NotifyContext';
import { useHost } from '../hostContext';
import { serves } from '../../api/hostClient';

/** The worktree is gone, broken or not yet created: the block carries the consent the restore needs. The primary is in the status row. */
export function PreviewWorktreeBlock({ worktree, availability }: { worktree?: WorktreeRecord; availability: Exclude<PreviewWorktreeAvailability, { state: 'available' }> }) {
  const commit = (worktree?.headSha ?? worktree?.baseSha)?.slice(0, 7);
  const external = availability.state !== 'absent' && availability.external;
  const kind = availability.state === 'absent' ? 'Worktree not prepared' : external ? 'Checkout unavailable' : availability.state === 'failed' ? 'Worktree setup failed' : 'Worktree missing';
  const title = availability.state === 'absent'
    ? 'Prepare the task worktree to run Preview'
    : external
      ? 'Reconnect the checkout to run Preview'
      : availability.state === 'failed'
        ? 'Retry the worktree setup to run Preview'
        : 'Restore the task worktree to run Preview';
  const summary = availability.state === 'absent'
    ? 'Preview runs from the task’s own checkout. Preparing it chooses a base branch and creates an isolated worktree; nothing in the source checkout changes.'
    : external
      ? `The connected checkout at ${worktree?.worktreePath ?? 'its folder'} is unavailable. Reconnect chooses its folder again; nothing is copied or changed.`
      : `${availability.state === 'failed' && worktree?.error ? `${worktree.error.replace(/\.?$/, '.')} ` : ''}${availability.state === 'failed' ? 'Retry runs the checkout again' : 'Restore checks the branch out again'}${commit ? ` at commit ${commit}` : ''}. Uncommitted files cannot be recovered; the preview configuration file was in that folder. Secrets and retained data are kept. Git checkout hooks and content filters can run local commands.`;
  return (
    <DecisionBlock
      kind={kind}
      tone={availability.pending ? 'info' : 'error'}
      meta={worktree ? `${worktree.branchName}${commit ? ` at ${commit}` : ''}` : undefined}
      title={title}
      summary={summary}
      details={
        worktree ? (
          <ul className="tm-preview-facts">
            <li><span className="tm-preview-facts__key">Branch</span><code>{worktree.branchName}</code></li>
            <li><span className="tm-preview-facts__key">Base</span><code>{worktree.baseRef ?? 'Detached HEAD'} @ {worktree.baseSha.slice(0, 12)}</code></li>
            {worktree.headSha ? <li><span className="tm-preview-facts__key">Commit</span><code>{worktree.headSha.slice(0, 12)}</code></li> : null}
            <li><span className="tm-preview-facts__key">Folder</span><code title={worktree.worktreePath}>{worktree.worktreePath}</code></li>
          </ul>
        ) : undefined
      }
    />
  );
}

/** Only what blocks a start, each as one row with its own control. */
export function PreviewRequirementsBlock({ taskId, requirements, status, busy, heldBy, run, onEditFile, secretReferences, onSecretReferences, refresh }: {
  taskId: string;
  requirements: NonNullable<ApplicationPreviewSnapshot['requirements']>;
  status?: PreviewStatus;
  busy: boolean;
  /** The element that says why the panel's steps wait, such as an offline runner. */
  heldBy?: string;
  run(action: () => Promise<unknown>): Promise<void>;
  onEditFile(): void;
  /** References the secret form is open for; an empty list opens the storage unlock. */
  secretReferences?: string[];
  onSecretReferences(references: string[] | undefined): void;
  refresh(): void;
}) {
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
  const storageNeeded = (!!storage && storage.state !== 'unlocked') || unavailable.some((secret) => secret.availability !== 'missing');
  const storageFor = [
    ...(storage && storage.state !== 'unlocked' && storage.services.length ? ['database credentials'] : []),
    ...unavailable.filter((secret) => secret.availability !== 'missing').map((secret) => secret.id)
  ];
  const storageSecrets = storageFor.filter((item) => item.includes('/')).length;
  const storageNeeds = [
    ...(storageFor.length > storageSecrets ? ['database credentials'] : []),
    ...(storageSecrets ? [`${storageSecrets} ${storageSecrets === 1 ? 'secret' : 'secrets'}`] : [])
  ].join(' and ');
  const missingSecrets = unavailable.filter((secret) => secret.availability === 'missing');
  const prerequisites = requirements.description?.prerequisites ?? [];
  const missingTools = prerequisites.filter((item) => item.status === 'missing');
  const unverified = prerequisites.filter((item) => item.status !== 'missing');
  const recipients = (secret: (typeof requirements.secrets)[number]) =>
    secret.bindings.map((binding) => `${binding.key} in ${binding.service ?? 'the application'}`).join(', ');
  const openSecret = secretReferences?.length === 1 ? secretReferences[0] : undefined;
  const inlineSecret = secretReferences && (secretReferences.length === 0
    ? storageNeeded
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
        notify(secretReferences.length === 0 ? 'Secret storage unlocked' : secretReferences.length === 1 ? 'Secret saved' : 'Secrets saved', 'success');
        onSecretReferences(undefined);
        refresh();
      }}
    />
  ) : null;
  return (
    <DecisionBlock kind="Before this runs" tone="action">
      {folders.size ? (
        <div className="tm-preview-requirement-group">
          <GroupLabel>Folders</GroupLabel>
          <div className="tm-preview-rows tm-preview-source-rows">
            {[...folders.values()].map(({ source, services }) => {
              const key = `${source.service}:${source.declaration}`;
              const directory = chosenFolders[key] ?? source.directory;
              const missing = source.missing && !chosenFolders[key];
              return (
                <Row
                  key={key}
                  // Where folders are not connected here, the row names the folder as the file does: its host keeps where it is.
                  name={<code>{connectsFolders ? basename(directory) : source.declaration}</code>}
                  {...(connectsFolders ? { title: directory } : {})}
                  detail={connectsFolders
                    ? <span className="tm-preview-path" title={directory}>{missing ? 'Not found in ' : ''}{shortenPath(parentPath(directory))}</span>
                    : missing ? 'Not found' : undefined}
                  end={
                    !connectsFolders ? undefined : missing ? (
                      <button
                        className="outline-button tm-preview-row-button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const selected = await native.chooseRepositoryFolder();
                            if (selected) setChosenFolders((value) => ({ ...value, [key]: selected }));
                          })
                        }
                      >
                        Choose folder
                      </button>
                    ) : (
                      <button
                        className="outline-button tm-preview-row-button"
                        disabled={busy}
                        onClick={() =>
                          void run(() => ops.connectApplicationPreviewSource({ taskId, service: source.service, directory, expected: expected(status) }))
                        }
                      >
                        Connect
                      </button>
                    )
                  }
                >
                  <span title={services.join(', ')}>{previewFolderUsage(services, typeOf)}</span>
                </Row>
              );
            })}
          </div>
          {offersConnect && connectsFolders ? <p className="tm-preview-help">Connected folders stay writable by preview commands until Task Monki quits.</p> : null}
          {!connectsFolders && [...folders.values()].some(({ source }) => source.outsideWorktree) ? (
            <p className="tm-preview-help">{facts.name} runs no preview from a folder outside the task’s worktree.</p>
          ) : null}
        </div>
      ) : null}
      {storageNeeded || missingSecrets.length ? (
        <div className="tm-preview-requirement-group">
          <div className="tm-preview-group-head">
            <GroupLabel>Secrets</GroupLabel>
            {missingSecrets.length >= 2 && !storageNeeded && previewSecrets ? (
              <button
                className="ghost-button tm-preview-row-button"
                aria-expanded={sequence}
                onClick={() => {
                  const references = missingSecrets.map((secret) => secret.id);
                  setSequenceFor(references.join('\0'));
                  onSecretReferences(references);
                }}
              >
                Add all values
              </button>
            ) : null}
          </div>
          <div className="tm-preview-rows tm-preview-secret-rows">
            {storageNeeded ? (
              <Row
                className="tm-preview-row--line"
                name="Secret storage"
                expansion={secretReferences?.length === 0 ? secretForm : undefined}
                detail={<span title={storageFor.length ? `Needed for ${storageFor.join(', ')}` : undefined}>{storage?.state === 'new' ? `Not set up on ${previewSecrets ? 'this computer' : facts.name}` : 'Locked'}{storageNeeds ? `, needed for ${storageNeeds}` : ''}</span>}
                end={previewSecrets ? (
                  <button className="outline-button tm-preview-row-button" onClick={() => onSecretReferences([])}>
                    {storage?.state === 'new' ? 'Set up storage' : 'Unlock storage'}
                  </button>
                ) : undefined}
              />
            ) : null}
            {shownSecrets.map((secret) => (
              <Row
                key={secret.id}
                className="tm-preview-row--line"
                name={<code title={secret.id}>{secret.id}</code>}
                detail={<span className="tm-preview-row__muted" title={recipients(secret)}>{recipients(secret)}</span>}
                end={previewSecrets ? <button className="outline-button tm-preview-row-button" aria-label={`Add value for ${secret.id}`} aria-expanded={openSecret === secret.id} onClick={() => onSecretReferences([secret.id])}>Add</button> : undefined}
                expansion={openSecret === secret.id && inlineSecret ? secretForm : undefined}
              />
            ))}
          </div>
          {!previewSecrets && missingSecrets.length ? <p className="tm-preview-help">An owner or admin adds missing secrets in Settings, in the repository’s setup.</p> : null}
          {shownSecrets.length < missingSecrets.length ? (
            <button className="ghost-button tm-preview-more" onClick={() => setAllSecrets(true)}>Show {missingSecrets.length - shownSecrets.length} more</button>
          ) : null}
          {secretReferences && !inlineSecret ? secretForm : null}
        </div>
      ) : secretReferences && !inlineSecret ? secretForm : null}
      {requirements.connections.length ? (
        <div className="tm-preview-requirement-group">
          <GroupLabel>Connections</GroupLabel>
          <div className="tm-preview-rows">
            {requirements.connections.map((service) => (
              <Row key={service} name={service} detail="Needs the address of the running service" end={<button className="outline-button tm-preview-row-button" disabled={busy} aria-describedby={heldBy} onClick={onEditFile}>Set address</button>} />
            ))}
          </div>
        </div>
      ) : null}
      {missingTools.length ? (
        <div className="tm-preview-requirement-group">
          <GroupLabel>Tools</GroupLabel>
          <div className="tm-preview-rows">
            {missingTools.map((item, i) => <Row key={i} name={item.service ?? item.requirement} detail={item.message} />)}
          </div>
        </div>
      ) : null}
      {unverified.length ? (
        <details className="tm-preview-disclosure">
          <DisclosureSummary>{unverified.length} other {unverified.length === 1 ? 'check' : 'checks'}</DisclosureSummary>
          <div className="tm-preview-rows">
            {unverified.map((item, i) => <Row key={i} name={item.service ?? item.requirement} detail={item.message} end="Checked at start" />)}
          </div>
        </details>
      ) : null}
    </DecisionBlock>
  );
}

/** The one explicit approval, bound to this attempt: what runs, where, and what a restart rewrites while something is live. */
export function PreviewRunApprovalBlock({ review, restart, projectDirectory, busy, heldBy, changes, onViewChanges }: {
  review: NonNullable<ApplicationPreviewSnapshot['approval'] | ApplicationPreviewSnapshot['restartReview']>;
  restart: boolean;
  projectDirectory?: string;
  busy: boolean;
  /** The element that says why the panel's steps wait, such as an offline runner. */
  heldBy?: string;
  /** Service-level changes since the serving run started; absent when the texts cannot be compared. */
  changes?: PreviewConfigurationChange[];
  onViewChanges(): void;
}) {
  const affected = review.affected ?? [];
  const everything = <PreviewRunReview description={review.description} projectDirectory={projectDirectory} />;
  return (
    <DecisionBlock
      kind={restart ? 'Restart review' : 'Approve this run'}
      tone="action"
      summary={restart ? 'Approving stops the serving app until the new version is ready.' : undefined}
      actions={restart && !changes ? <button className="ghost-button" disabled={busy} aria-describedby={heldBy} onClick={onViewChanges}>View changes</button> : undefined}
    >
      {restart && changes ? (
        <>
          <GroupLabel>Changes</GroupLabel>
          <div className="tm-preview-rows">
            {changes.length ? (
              changes.map((change, i) => (
                <Row key={i} name={change.service} detail={change.change} end={change.concealed ? 'value concealed' : <button className="ghost-button" disabled={busy} aria-describedby={heldBy} onClick={onViewChanges}>View</button>} />
              ))
            ) : (
              <Row name="preview.yaml" detail="Runs the same configuration; only comments or formatting differ." end={<button className="ghost-button" disabled={busy} aria-describedby={heldBy} onClick={onViewChanges}>View</button>} />
            )}
          </div>
        </>
      ) : null}
      {affected.length ? (
        <>
          <GroupLabel>Rewrites live folders</GroupLabel>
          <div className="tm-preview-rows">
            {affected.map((row) => (
              <Row key={row.job} name={row.job} detail={<code className="tm-preview-path" title={row.directory}>{shortenPath(row.directory)}</code>} end={<CopyPath path={row.directory} />}>
                Shared with {row.previews.join(', ')}; this step can change files they use.
              </Row>
            ))}
          </div>
        </>
      ) : null}
      {restart ? (
        <details className="tm-preview-disclosure">
          <DisclosureSummary>Everything that will run</DisclosureSummary>
          {everything}
        </details>
      ) : (
        everything
      )}
    </DecisionBlock>
  );
}

/** What failed, from the evidence, with the recommended next step first. */
export function PreviewDiagnosisBlock({ diagnosis, meta, primary, secondary, more, heldBy, onOpenLogs }: {
  diagnosis: Omit<PreviewDiagnosis, 'command'>;
  meta: string;
  /** The element that says why the panel's steps wait, such as an offline runner. */
  heldBy?: string;
  /** The recovery, where the reader may recover the preview; other readers only read why. */
  primary?: { label: string; onSelect(): void; disabled?: boolean; disabledReason?: string };
  secondary?: { label: string; onSelect(): void; disabled?: boolean; disabledReason?: string };
  more?: ActionMenuItem[];
  onOpenLogs(): void;
}) {
  return (
    <DecisionBlock
      kind={`${diagnosis.service ?? 'Application'} failed`}
      meta={meta}
      tone="error"
      title={diagnosis.title}
      summary={diagnosis.summary}
      actions={primary ? (
        <>
          <button className="outline-button" disabled={primary.disabled} title={primary.disabledReason} aria-describedby={primary.disabled ? heldBy : undefined} onClick={primary.onSelect}>{primary.label}</button>
          {secondary ? <button className="ghost-button" disabled={secondary.disabled} title={secondary.disabledReason} aria-describedby={secondary.disabled ? heldBy : undefined} onClick={secondary.onSelect}>{secondary.label}</button> : null}
          {more?.length ? <ActionMenu label="More recovery actions" trigger={<>More<ChevronDown size={13} aria-hidden="true" /></>} items={more} /> : null}
        </>
      ) : undefined}
      details={
        <ul className="tm-preview-facts">
          <li><span className="tm-preview-facts__key">Observed</span><span>{diagnosis.observed}</span></li>
          <li><span className="tm-preview-facts__key">Unknown</span><span>{diagnosis.unknown}</span></li>
          <li><span className="tm-preview-facts__key">Runtime</span><span>{diagnosis.guarantee}</span></li>
          {!diagnosis.excerpt ? <li><span className="tm-preview-facts__key">Logs</span><span><button className="ghost-button" onClick={onOpenLogs}>Open in Logs</button></span></li> : null}
        </ul>
      }
    >
      {diagnosis.excerpt ? (
        <div className="tm-preview-excerpt">
          <div className="tm-preview-excerpt__bar">
            <span>{diagnosis.service ? `Last output from ${diagnosis.service}` : 'Last output'}</span>
            <button className="ghost-button" onClick={onOpenLogs}>Open in Logs</button>
          </div>
          <pre>{diagnosis.excerpt}</pre>
        </div>
      ) : null}
    </DecisionBlock>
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
    <div className="tm-preview-setup">
      <p className="tm-preview-help">{lead}</p>
      {facts?.length ? (
        <>
          <GroupLabel>From the project files</GroupLabel>
          <div className="tm-preview-rows">
            {facts.map((fact, i) => <Row key={i} name={fact.label} detail={fact.detail} end={<code>{fact.source}</code>} />)}
          </div>
        </>
      ) : null}
      {error ? <p className="tm-preview-help">The project files could not be read: {error}</p> : null}
    </div>
  );
}
