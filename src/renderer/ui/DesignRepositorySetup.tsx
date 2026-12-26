import { useRef, useState, type FormEvent } from 'react';
import type { DesignDetailSnapshot } from '../../shared/contracts';
import { ApplicationPreviewPanel } from './preview/ApplicationPreviewPanel';
import type { PreviewAgentChat, PreviewProposalActions } from './preview/PreviewAgentProps';
import { DisclosureChevron } from './DisclosureChevron';
import { useHost } from './hostContext';
import { failureMessage } from './ErrorDetail';
import { Select } from './Select';
import { Notice } from './Notice';
import { SectionHead } from './Heads';

/**
 * Repository selection belongs to creation; application setup belongs to Preview. The Design's
 * own Preview conversation drafts `preview.yaml` on its workspace, as on a task. A runner's Design
 * offers its driver the application and Start Design: its `preview.yaml` is set up on the runner's
 * repository, and its runs are approved by the runner's operator, so `previewSetup` is off and
 * there is no workspace of the person's own to open.
 */
export function DesignRepositorySetup({ project, previewSetup, agent, proposals, onUpdate, onOpenLocation, onModalOpenChange }: {
  project: DesignDetailSnapshot;
  /** The Preview panel for the Design's workspace, where the person sets its application up. */
  previewSetup: boolean;
  agent?: PreviewAgentChat;
  proposals?: PreviewProposalActions;
  onUpdate(detail: DesignDetailSnapshot): void;
  onOpenLocation?(): Promise<void>;
  onModalOpenChange(open: boolean): void;
}) {
  const { ops } = useHost();
  const root = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [routeId, setRouteId] = useState(project.task.designPreviewTarget?.routeId ?? 'app');
  const setup = project.repositorySetup;
  const spec = setup?.description?.spec;
  const services = spec?.type === 'environment' ? Object.entries(spec.services).filter(([, value]) => ['static', 'command', 'attach', 'preview'].includes(value.type)).map(([id]) => id)
    : spec?.type === 'compose' ? spec.services.filter(value => Object.keys(value.ports).length).map(value => value.id) : [];
  const active = Boolean(project.currentRun && ['QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING', 'RECOVERY_REQUIRED'].includes(project.currentRun.status));
  const refresh = async () => onUpdate(await ops.getDesign({ designId: project.task.id }));
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await action(); await refresh(); }
    catch (caught) { setError(failureMessage(caught, 'Preview setup failed.')); }
    finally { setBusy(false); }
  };
  const selectTarget = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    await run(() => ops.updateDesignPreviewTarget({ designId: project.task.id, target: {
      routeId: String(values.get('routeId')), entryPath: String(values.get('entryPath'))
    } }));
  };
  if (project.task.workflowPhase === 'ARCHIVED') return null;
  return <section ref={root} className="tm-design-repository-setup" aria-label="Preview configuration" tabIndex={-1}>
    {setup?.workspaceChanged || project.currentWorktree?.status !== 'PRESENT' ? <div className="tm-design-repository-setup__notice">
      <p role="status">{setup?.blocker}</p>
      <div className="tm-design-repository-setup__actions">
        {project.currentWorktree && ['MISSING', 'ERROR'].includes(project.currentWorktree.status) ? <button className="outline-button" disabled={busy || active} onClick={() => void run(() => ops.prepareWorktree({ taskId: project.task.id, intent: 'RECOVER' }))}>Recover workspace</button> : null}
        {setup?.workspaceChanged ? <button className="outline-button" disabled={busy || active} onClick={() => void run(() => ops.startDesign({ designId: project.task.id, acceptWorkspaceSnapshotId: setup.workspaceSnapshotId }))}>Continue with these changes</button> : null}
      </div>
    </div> : null}
    {previewSetup && project.currentWorktree?.status === 'PRESENT' ? <ApplicationPreviewPanel taskId={project.task.id} projectName={project.repository.name} worktree={project.currentWorktree} onModalOpenChange={onModalOpenChange}
      agent={agent && active ? { ...agent, host: { ...agent.host, away: agent.host.away ?? 'Wait for the Design turn to finish.' } } : agent}
      proposals={proposals && { ...proposals, accept: async (taskId, draftId, yaml) => {
        const result = await proposals.accept(taskId, draftId, yaml);
        await refresh();
        return result;
      } }} /> : null}
    {spec ? <section className="tm-design-repository-setup__application" aria-labelledby="design-application-title">
      <SectionHead id="design-application-title" title="Design target" />
      <form key={JSON.stringify(project.task.designPreviewTarget)} className="field-grid tm-design-repository-fields" onSubmit={event => void selectTarget(event)}>
        <label className="field"><span>Application</span><Select label="Application" name="routeId" fills value={routeId} onChange={setRouteId} disabled={busy || active}
          options={[{ value: 'app', label: 'Primary application' }, ...services.filter((id) => id !== 'app').map((id) => ({ value: id, label: id }))]} /></label>
        <label className="field"><span>Entry path</span><input name="entryPath" defaultValue={project.task.designPreviewTarget?.entryPath ?? '/'} required disabled={busy || active} /></label>
        <button className="outline-button" disabled={busy || active}>Select application</button>
      </form>
    </section> : null}
    <Notice>{error}</Notice>
    {project.turns.some(turn => !turn.runId && !turn.outcome) ? <div>
      {setup?.blocker && !setup.workspaceChanged ? <p className="tm-application-preview__notice">{setup.blocker}</p> : null}
      <button className="primary-button" disabled={busy || active || Boolean(setup?.blocker)} title={setup?.blocker} onClick={() => void run(() => ops.startDesign({ designId: project.task.id }))}>Start Design</button>
    </div> : null}
    {project.currentWorktree ? <details className="tm-preview-disclosure tm-design-repository-setup__workspace">
      <summary><DisclosureChevron /><span>Workspace details</span></summary>
      <dl className="tm-preview-keyvalues"><div><dt>Repository</dt><dd>{project.repository.name}</dd></div><div><dt>Base</dt><dd><code>{project.currentWorktree.baseRef ?? project.currentWorktree.baseSha.slice(0, 8)}</code></dd></div><div><dt>Branch</dt><dd><code>{project.currentWorktree.branchName}</code></dd></div></dl>
      {onOpenLocation && project.currentWorktree.status === 'PRESENT' ? <button className="outline-button" disabled={busy} onClick={() => void run(onOpenLocation)}>Open workspace</button> : null}
    </details> : null}
  </section>;
}
