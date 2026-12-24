import type { TaskAttention } from '../../shared/collab/domain';
import type { WorkflowPhase } from '../../shared/contracts';
import type { RunnerPresence } from '../../shared/teamAdmin';
import { clockOrDay, humanizeEnum } from './formatting';
import { isInFlightTask } from './taskAttention';
import { describeTaskLifecycle, type TaskLifecycleStep } from './taskLifecycle';
import { BOARD_COLUMNS, describeTaskStatus, type TaskCardSource } from './taskView';

/** The parts of a shared task the team list reads. */
export interface TeamTaskSource {
  taskId: string;
  title: string;
  workflowPhase: WorkflowPhase | null;
  createdBy: { personId: string; displayName: string } | null;
  driver: { personId: string; displayName: string } | null;
  host: { name: string } & RunnerPresence;
  requests: { waiting: number; toCheck: number };
  attention: TaskAttention | null;
}

/**
 * The open task's entry after a read of it. What moved (its lease, driver, phase) comes
 * only from a read not older than the one held, so an older read never takes it back. Where its
 * runner stands is the directory's alone, as every list says it: a read of the task itself, which
 * its runner answers or the hub refuses on its behalf, keeps the one held.
 */
export function followTeamTask<T extends { leaseVersion: number; receivedSequence: number; host: object }>(
  held: T, incoming: T, from: 'directory' | 'read'
): T {
  const newer = incoming.leaseVersion >= held.leaseVersion && incoming.receivedSequence >= held.receivedSequence;
  const base = newer ? incoming : held;
  const host = from === 'directory' ? incoming.host : held.host;
  return base.host === host ? base : { ...base, host };
}

/** The phase as the board names it, so a task reads the same in both places. */
export function teamPhaseStatus(phase: WorkflowPhase | null): { label: string; tone: (typeof BOARD_COLUMNS)[number]['tone'] } {
  // A canceled or archived task shares the Done lane but is not done; the board card names it.
  if (phase === 'CANCELED' || phase === 'ARCHIVED') return { label: humanizeEnum(phase), tone: 'neutral' };
  const column = phase ? BOARD_COLUMNS.find((candidate) => candidate.phases.includes(phase)) : undefined;
  return column ? { label: column.label, tone: column.tone } : { label: 'Unknown', tone: 'neutral' };
}

/**
 * The head's word for a team task, for those who read its repository: the desktop head's
 * (`describeTaskStatus`), such as "Interrupted" after a stop. Work in flight on a runner that is
 * offline is not known to be in flight now, so the board column says where it was instead.
 */
export function teamDetailStatus(task: TaskCardSource, online: boolean): { label: string; tone: (typeof BOARD_COLUMNS)[number]['tone'] } {
  const inFlight = isInFlightTask(task) || task.projection.agentReview?.status === 'RUNNING';
  return !online && inFlight ? teamPhaseStatus(task.workflowPhase) : describeTaskStatus(task);
}

/**
 * The track of a team task's page: its status word is the head's (`teamDetailStatus`), and work
 * on a runner that is away is not shown in flight.
 */
export function teamLifecycle(task: TaskCardSource, online: boolean): TaskLifecycleStep[] {
  const steps = describeTaskLifecycle(task);
  return online ? steps : steps.map((step) => step.state === 'current' ? { ...step, status: teamDetailStatus(task, false), inFlight: false } : step);
}

/**
 * Where a runner stands. Offline without a reason, it is not known to have stopped and may still
 * work. One the hub never heard has not connected yet.
 */
export function runnerPresence(
  host: Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>
): 'ONLINE' | 'STOPPED' | 'UNREACHABLE' | 'REVOKED' | 'NOT_CONNECTED' {
  if (host.state === 'ONLINE') return 'ONLINE';
  if (host.offline === 'REVOKED' || host.offline === 'STOPPED') return host.offline;
  return host.lastSeenAt ? 'UNREACHABLE' : 'NOT_CONNECTED';
}

/**
 * Where a runner stands as Settings says it, in one vocabulary with its time (DESIGN.md Appendix B):
 * "Online", "Stopped at 2:31 PM", "Unreachable since 2:31 PM", "Revoked at 2:31 PM", "Not
 * connected yet"; another day takes the date.
 */
export function runnerStateWords(host: Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt' | 'revokedAt'>, now = new Date()): string {
  const heard = host.lastSeenAt ? clockOrDay(host.lastSeenAt, now) : undefined;
  const at = (time: ReturnType<typeof clockOrDay>) => (time ? ` ${time.today ? 'at' : 'on'} ${time.text}` : '');
  switch (runnerPresence(host)) {
    case 'ONLINE': return 'Online';
    case 'STOPPED': return `Stopped${at(heard)}`;
    case 'UNREACHABLE': return heard ? `Unreachable since ${heard.text}` : 'Unreachable';
    case 'REVOKED': return `Revoked${at(host.revokedAt ? clockOrDay(host.revokedAt, now) : undefined)}`;
    case 'NOT_CONNECTED': return 'Not connected yet';
  }
}

/**
 * Why a runner's steps wait, as one fact from what the hub knows of it, wherever a step on it
 * is held: "linux-runner is stopped", "is unreachable since 2:31 PM", "has not connected yet", "was
 * revoked". Undefined while it is online. Its operator starts it where it runs.
 */
export function runnerAwayWords(runner: { name: string } & Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>, now = new Date()): string | undefined {
  const heard = runner.lastSeenAt ? clockOrDay(runner.lastSeenAt, now) : undefined;
  switch (runnerPresence(runner)) {
    case 'ONLINE': return undefined;
    case 'STOPPED': return `${runner.name} is stopped`;
    case 'UNREACHABLE': return heard ? `${runner.name} is unreachable since ${heard.text}` : `${runner.name} is unreachable`;
    case 'REVOKED': return `${runner.name} was revoked`;
    case 'NOT_CONNECTED': return `${runner.name} has not connected yet`;
  }
}

/**
 * A task or Design whose runner was revoked: it cannot continue, and only the hub's record
 * stands. Until archived, its word on every list and page; then nothing more than its phase.
 */
export function strandedStatus(task: { host: Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>; workflowPhase: WorkflowPhase | null }):
  { label: string; tone: 'error' } | undefined {
  return runnerPresence(task.host) === 'REVOKED' && task.workflowPhase !== 'ARCHIVED' ? { label: 'Runner removed', tone: 'error' } : undefined;
}

/**
 * The hub's one step out for a stranded task or Design, for this person: Archive for one who
 * may drive it or administers its team, then Delete for an admin. None while its runner stands.
 */
export function strandedExit(
  task: { host: Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>; workflowPhase: WorkflowPhase | null },
  membership: { role?: string; canDrive: boolean; repositoryRead: boolean } | undefined
): 'ARCHIVE' | 'DELETE' | undefined {
  if (runnerPresence(task.host) !== 'REVOKED' || !membership) return undefined;
  const admin = membership.role !== undefined && membership.role !== 'member';
  if (task.workflowPhase !== 'ARCHIVED') return admin || (membership.canDrive && membership.repositoryRead) ? 'ARCHIVE' : undefined;
  return admin ? 'DELETE' : undefined;
}

/** The word for where a runner stands, where a list of runners names it alone. */
export function runnerPresenceWord(host: Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>): string {
  return { ONLINE: 'Online', STOPPED: 'Stopped', UNREACHABLE: 'Unreachable', REVOKED: 'Revoked', NOT_CONNECTED: 'Offline' }[runnerPresence(host)];
}

/** A moment as the words around it say it: "at 14:02" or "since 14:02" today, "on Oct 28" or "since Oct 28" before. */
function moment(value: string | null | undefined, now: Date): { at: string; since: string } | undefined {
  const time = value ? clockOrDay(value, now) : undefined;
  return time ? { at: `${time.today ? 'at' : 'on'} ${time.text}`, since: `since ${time.text}` } : undefined;
}

function withMoment(words: string | undefined): string {
  return words ? ` ${words}` : '';
}

/**
 * The driver's Now panel for a turn or review in flight while its runner is away, which it names: it
 * is not known to be working. Unreachable, it may still be; stopped, the turn ended with the
 * runner, or had not started, and the panel's steps say what can follow; revoked, nothing more of it
 * reaches the page.
 */
export function runnerAwayWork(
  host: RunnerPresence & { name: string }, work: 'turn' | 'queued' | 'review', now = new Date()
): { headline: string; detail: string } | undefined {
  const presence = runnerPresence(host);
  const what = work === 'review' ? 'review' : 'turn';
  const at = withMoment(moment(host.lastSeenAt, now)?.at);
  switch (presence) {
    case 'ONLINE': return undefined;
    case 'REVOKED':
      return {
        headline: `${host.name} was revoked${withMoment(moment(host.revokedAt, now)?.at)}`,
        detail: `It can no longer connect; the ${what} shows as it was last read.`
      };
    case 'STOPPED':
      return {
        headline: `${host.name} stopped${at}`,
        detail: work === 'review' ? `The review was interrupted; it can be run again when ${host.name} is back.`
          : work === 'queued' ? `The turn had not started; it can be retried when ${host.name} is back.`
            : 'The turn was interrupted.'
      };
    default:
      return work === 'review'
        ? { headline: `Last seen reviewing${at}`, detail: `${host.name} may still be reviewing; changes show when it reconnects.` }
        : {
          headline: work === 'queued' ? `Last seen queued${at}` : `Last seen working${at}`,
          detail: `${host.name} may ${work === 'queued' ? 'have started it' : 'still be working'}; changes show when it reconnects. An approval it asks for waits.`
        };
  }
}
