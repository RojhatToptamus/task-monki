import { useState } from 'react';
import type { DesignDetailSnapshot } from '../../shared/contracts';
import { ApplicationPreviewPanel } from './preview/ApplicationPreviewPanel';
import type { PreviewAgentChat, PreviewProposalActions } from './preview/PreviewAgentProps';
import { useHost } from './hostContext';
import { failureMessage } from '../model/failureMessage';
import { TextField } from '../parts/TextField';
import { Field } from '../parts/Field';
import { Button } from '../parts/Button';
import { Select } from '../parts/Select';
import { Notice } from '../parts/Notice';
import { Section } from '../parts/Section';
import { Card } from '../parts/Card';
import { Columns } from '../parts/Columns';
import { Group } from '../parts/Group';
import { Stack } from '../parts/Stack';
import { Steps } from '../parts/steps';
import { Text } from '../parts/Text';
import { Disclosure } from '../parts/Disclosure';
import { Fact, Facts } from '../parts/Facts';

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [routeId, setRouteId] = useState(project.task.designPreviewTarget?.routeId ?? 'app');
  const [entryPath, setEntryPath] = useState(project.task.designPreviewTarget?.entryPath ?? '/');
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
  if (project.task.workflowPhase === 'ARCHIVED') return null;
  const waiting = project.turns.some((turn) => !turn.runId && !turn.outcome);
  const repairs = [
    ...(project.currentWorktree && ['MISSING', 'ERROR'].includes(project.currentWorktree.status) ? [<Button key="recover" look="main" disabled={busy || active} onPress={() => void run(() => ops.prepareWorktree({ taskId: project.task.id, intent: 'RECOVER' }))}>Recover workspace</Button>] : []),
    ...(setup?.workspaceChanged ? [<Button key="accept" look="main" disabled={busy || active} onPress={() => void run(() => ops.startDesign({ designId: project.task.id, acceptWorkspaceSnapshotId: setup.workspaceSnapshotId }))}>Continue with these changes</Button>] : [])
  ];
  return (
    <Stack gap="sections" label="Preview configuration">
      {setup?.blocker && (setup.workspaceChanged || project.currentWorktree?.status !== 'PRESENT') ? <Card title={setup.blocker} steps={repairs.length ? repairs : undefined} /> : null}
      {previewSetup && project.currentWorktree?.status === 'PRESENT' ? <ApplicationPreviewPanel taskId={project.task.id} projectName={project.repository.name} worktree={project.currentWorktree} onModalOpenChange={onModalOpenChange}
        agent={agent && active ? { ...agent, host: { ...agent.host, away: agent.host.away ?? 'Wait for the Design turn to finish.' } } : agent}
        proposals={proposals && { ...proposals, accept: async (taskId, draftId, yaml) => {
          const result = await proposals.accept(taskId, draftId, yaml);
          await refresh();
          return result;
        } }} /> : null}
      {spec ? (
        <Section title="Design target">
          <Stack onSubmit={() => void run(() => ops.updateDesignPreviewTarget({ designId: project.task.id, target: { routeId, entryPath } }))}>
            <Columns>
              <Field label="Application"><Select label="Application" fills value={routeId} onChange={setRouteId} disabled={busy || active}
                options={[{ value: 'app', label: 'Primary application' }, ...services.filter((id) => id !== 'app').map((id) => ({ value: id, label: id }))]} /></Field>
              <Field label="Entry path"><TextField value={entryPath} required disabled={busy || active} onChange={setEntryPath} /></Field>
            </Columns>
            <Steps><Button submits disabled={busy || active}>Select application</Button></Steps>
          </Stack>
        </Section>
      ) : null}
      <Notice>{error}</Notice>
      {waiting ? (
        <Steps><Button look="main" held={setup?.blocker && !setup.workspaceChanged ? setup.blocker : undefined} disabled={busy || active || Boolean(setup?.workspaceChanged)}
          onPress={() => void run(() => ops.startDesign({ designId: project.task.id }))}>Start Design</Button></Steps>
      ) : null}
      {project.currentWorktree ? (
        <Disclosure label="Workspace details">
          <Group label="Workspace details"><Facts wraps>
            <Fact label="Repository">{project.repository.name}</Fact>
            <Fact label="Base"><Text role="code">{project.currentWorktree.baseRef ?? project.currentWorktree.baseSha.slice(0, 8)}</Text></Fact>
            <Fact label="Branch"><Text role="code">{project.currentWorktree.branchName}</Text></Fact>
          </Facts></Group>
          {onOpenLocation && project.currentWorktree.status === 'PRESENT' ? <Steps><Button disabled={busy} onPress={() => void run(onOpenLocation)}>Open workspace</Button></Steps> : null}
        </Disclosure>
      ) : null}
    </Stack>
  );
}
