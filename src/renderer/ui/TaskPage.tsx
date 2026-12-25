import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { HostClient } from '../api/hostClient';
import { taskDetailRecords } from '../model/taskDetailRecords';
import { HostContext } from './hostContext';
import { TaskDetail, type DetailTab } from './TaskDetail';
import { TaskPageSkeleton } from './TaskPageSkeleton';
import { HubSessionContext, type HubSessionScope } from './team/useHubSession';
import { useTeamTask } from './team/useTeamTask';
import { RunnerBillingProvider } from './team/hubRunnerConnections';
import { useLocalWorkspace } from './local/localWorkspace';
import { useHostTask } from './useHostTask';
import { LiveOutputContext } from './liveOutputContext';
import { useTaskActions, type TaskPageEffect } from './useTaskActions';

interface TaskPageProps {
  /** The task, by its host and its id: This computer's host id is `local`. */
  hostId: string;
  taskId: string;
  /** What an action asks of the root the page is shown in: the one way out of the page. */
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  /** Where the window's frame puts the page's title row and its heading; the tab the page opens on. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
  titlebarSlot?: HTMLElement | null;
  initialTab?: DetailTab;
  /** The root holds a dialog of its own over the page. */
  covered?: boolean;
}

/**
 * The task page, the same for every task on every platform: it reads the task from its
 * host's client, This computer's or a runner's through the hub, binds the task's steps to that client
 * (`useTaskActions`), and tells the app only what reaches past it (`onEffect`).
 */
export function TaskPage(props: TaskPageProps) {
  const local = useLocalWorkspace();
  const scope = useContext(HubSessionContext);
  // This computer's own task, or one a runner shares with its team, reached through the hub session.
  const own = local && props.hostId === local.host.facts.hostId ? local.host : undefined;
  const client: HostClient | undefined = own ?? scope?.session.host(props.hostId);
  if (!client) return <TaskPageSkeleton tab={props.initialTab} titlebarSlot={props.titlebarSlot} />;
  return (
    <HostContext.Provider value={client}>
      <HostTaskPage {...props} client={client} scope={own ? undefined : scope} />
    </HostContext.Provider>
  );
}

/** `scope`: the hub session through which the task is shared with its team; none for This computer's own. */
function HostTaskPage(props: TaskPageProps & { client: HostClient; scope: HubSessionScope | undefined }) {
  const { client, scope, taskId, onEffect } = props;
  const shared = Boolean(scope);
  const effects = useRef(onEffect);
  effects.current = onEffect;
  // A dialog of the page's own holds the window still, and observing the checkout with it.
  const [modalOpen, setModalOpen] = useState(false);
  const onModalOpenChange = useCallback((open: boolean) => {
    setModalOpen(open);
    void effects.current({ kind: 'modal', open });
  }, []);
  // A task shared through the hub: its place in the team, and what the hub holds of it.
  const team = useTeamTask(scope, shared ? taskId : undefined,
    () => void effects.current({ kind: 'closed', deleted: false, hostId: client.facts.hostId, taskId }));
  // A task no longer shared is read and followed no more.
  const read = useHostTask(client, shared && (!team || team.removed) ? undefined : taskId);
  const ownHeading = useRef<HTMLHeadingElement>(null);
  const heading = props.headingRef ?? ownHeading;
  const { content } = read;
  const full = content?.kind === 'FULL' ? content : undefined;
  const records = useMemo(() => (full ? taskDetailRecords(full.detail) : undefined), [full]);
  const actions = useTaskActions(client, taskId, {
    read, ...(full ? { detail: full.detail } : {}), ...(records ? { records } : {}), ...(team ? { team } : {}),
    onEffect, fallbackFocus: heading, covered: Boolean(props.covered) || modalOpen
  });
  // The title takes the focus as the page first shows the task: a shared task's from its place in
  // the team, This computer's once read. Later, as what it shows changes (its detail arrives, or it goes),
  // only when nothing else holds the focus: the card or New task that opened it has gone.
  const shown = shared ? Boolean(team) : Boolean(content);
  const shows = `${content?.kind ?? 'none'}:${team?.removed ?? false}`;
  const first = useRef(true);
  useEffect(() => {
    if (!shown) return;
    const frame = window.requestAnimationFrame(() => {
      if (first.current || !document.activeElement || document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
      first.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [shown, shows, heading]);
  const local = useLocalWorkspace();
  const listed = local?.listed(taskId);
  // The page says what the agent can do now, so it waits for the agents as it does for the task.
  const reading = shared ? !team : !read.error && (!records || Boolean(local?.agentsReading));

  if (reading) return <TaskPageSkeleton tab={props.initialTab} listed={listed} titlebarSlot={props.titlebarSlot} />;
  if (!shared && !records) {
    return (
      <main className="tm-main" aria-live="polite">
        <div className="tm-main__head">
          <div>
            <h1 className="tm-main__title">{listed?.task.title ?? 'Task'}</h1>
            <span className="tm-main__subtitle">The task could not be loaded.</span>
          </div>
        </div>
        <div className="tm-error tm-error--page">{read.error}</div>
      </main>
    );
  }
  const common = {
    ...actions,
    titlebarSlot: props.titlebarSlot,
    headingRef: heading,
    ...(props.initialTab ? { initialTab: props.initialTab } : {}),
    onModalOpenChange
  };
  // On a runner, each reader reads a turn's "Billed to" as theirs or its person's.
  const page = records && full ? (
    <TaskDetail {...common}
      task={records.task} repository={full.detail.repository} run={records.run} worktree={records.worktree}
      gitSnapshot={records.gitSnapshot} gitSnapshots={records.gitSnapshots} deliveryCheck={records.deliveryCheck} branchPublication={records.branchPublication}
      pullRequest={records.pullRequest} pullRequestHeads={records.pullRequestHeads} checksMayNotHaveStarted={records.checksMayNotHaveStarted}
      ciRollup={records.ciRollup} reviewRollup={records.reviewRollup} mergeSnapshot={records.mergeSnapshot}
      events={records.events} runs={records.runs} sessions={records.conversations.task.sessions} items={records.conversations.task.items}
      planRevisions={records.conversations.task.plans} usageSnapshots={records.usage}
      settingsObservations={records.settings} subagentObservations={records.subagents}
      artifacts={full.detail.artifacts} textExcerpts={full.detail.textExcerpts} attachments={records.attachments}
      interactions={records.conversations.task.interactions} messages={records.conversations.task.messages} detail={full.detail}
      onOpenTask={(id) => void effects.current({ kind: 'open', from: { hostId: client.facts.hostId, taskId }, hostId: client.facts.hostId, taskId: id })} />
  ) : (
    <TaskDetail {...common} gitSnapshots={[]} events={[]} runs={[]} sessions={[]} items={[]} planRevisions={[]}
      usageSnapshots={[]} settingsObservations={[]} subagentObservations={[]} artifacts={[]} attachments={[]} interactions={[]}
      messages={[]} />
  );
  return <RunnerBillingProvider session={scope?.session} hostId={client.facts.hostId}>
    <LiveOutputContext.Provider value={read.live}>{page}</LiveOutputContext.Provider>
  </RunnerBillingProvider>;
}
