import type { TaskAttention, TaskKind } from '../../shared/collab/domain';
import type { DesignStatus, WorkflowPhase } from '../../shared/contracts';
import type { RunnerPresence } from '../../shared/teamAdmin';
import type { DesignProjectDetail, DesignProjectSummary } from './designs';
import { strandedStatus } from './team';

/**
 * A Design in the Designs page's one list: This computer's, or a runner's from the hub's
 * directory, with where it lives as the task lists say it.
 */
export type ListedDesign = DesignProjectSummary & {
  hostId: string;
  /** The runner it lives on; absent for This computer's. */
  runnerName?: string;
  /** Its runner was revoked, so it cannot continue: said in place of its status. */
  stranded?: { label: string; tone: 'error' };
};

/** A runner's task as the hub's directory lists it, as far as Designs read it. */
export interface DirectoryEntry {
  taskId: string;
  kind: TaskKind;
  organizationId: string;
  title: string;
  workflowPhase: WorkflowPhase | null;
  attention: TaskAttention | null;
  driver: { personId: string; displayName: string } | null;
  host: { hostId: string; name: string } & Pick<RunnerPresence, 'state' | 'offline' | 'lastSeenAt'>;
}

/** Who the person is at the hub, as far as their rights on a runner's Design go. */
export interface DirectoryMember {
  user: { id: string };
  memberships: ReadonlyArray<{ organizationId: string; role?: string; canDrive: boolean; repositoryRead: boolean }>;
}

/** This computer's Designs, then the runners' the directory lists (kind DESIGN), each once. */
export function listedDesigns(input: {
  localHostId?: string;
  local?: readonly DesignProjectSummary[];
  directory?: readonly DirectoryEntry[];
}): ListedDesign[] {
  const local = input.localHostId ? (input.local ?? []).map((design): ListedDesign => ({ ...design, hostId: input.localHostId! })) : [];
  const seen = new Set(local.map((design) => design.id));
  const runners = (input.directory ?? [])
    .filter((task) => task.kind === 'DESIGN' && !seen.has(task.taskId))
    .map((task): ListedDesign => {
      const stranded = strandedStatus(task);
      return {
      id: task.taskId,
      title: task.title,
      runtimeId: '',
      status: runnerDesignStatus(task),
      // The directory keeps no time: the runner's Designs follow This computer's, by title.
      updatedAt: '',
      unread: false,
      answered: false,
      hostId: task.host.hostId,
      runnerName: task.host.name,
      ...(stranded ? { stranded } : {})
      };
    });
  return [...local, ...runners];
}

/** What the directory says of a runner's Design: archived, waiting on its driver, at work, or ready. */
export function runnerDesignStatus(task: Pick<DirectoryEntry, 'workflowPhase' | 'attention'>): DesignStatus {
  if (task.workflowPhase === 'ARCHIVED') return 'ARCHIVED';
  if (task.attention) return 'NEEDS_INPUT';
  if (task.workflowPhase === 'IN_PROGRESS') return 'UPDATING';
  return 'READY';
}

/**
 * What the person may do with a runner's Design, by their membership in its team and who
 * holds its wheel: read it with repository read, change it while they drive, take the wheel where
 * they may drive. Facts the directory does not have read as "no".
 */
export interface RunnerDesignRights {
  reads: boolean;
  drives: boolean;
  mayTakeWheel: boolean;
  driverName?: string;
}

export function runnerDesignRights(task: Pick<DirectoryEntry, 'organizationId' | 'driver'>, member: DirectoryMember | undefined): RunnerDesignRights {
  const membership = member?.memberships.find((candidate) => candidate.organizationId === task.organizationId);
  const reads = membership?.repositoryRead === true;
  const mayDrive = reads && membership?.canDrive === true;
  const drives = mayDrive && task.driver?.personId === member?.user.id;
  return { reads, drives, mayTakeWheel: mayDrive && !drives, ...(task.driver ? { driverName: task.driver.displayName } : {}) };
}

/**
 * The Design as the person may act on it: one who does not drive it reads it, with every step its
 * driver takes withheld and the reason said where a message would go.
 */
export function designForRights(project: DesignProjectDetail, rights: RunnerDesignRights): DesignProjectDetail {
  if (rights.drives) return project;
  return {
    ...project,
    actions: {
      ...project.actions,
      canRefine: false,
      refineDisabledReason: rights.driverName ? `${rights.driverName} drives this Design.` : 'Take the wheel to change this Design.',
      canStop: false,
      canRestart: false,
      canRestore: false,
      canDuplicate: false,
      canArchive: false,
      canDelete: false
    }
  };
}

/** The message a framed Design posts to ask for a link (`/__tm/design.js`). */
export const DESIGN_LINK_MESSAGE = 'task-monki-design-link';
const LINK_MAX_CHARACTERS = 2_048;

/**
 * A link a framed Design asks the page to open, only as https without credentials, and its host
 * to show; anything else is no request.
 */
export function designFrameLink(data: unknown): { url: string; host: string } | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const { type, url } = data as { type?: unknown; url?: unknown };
  if (type !== DESIGN_LINK_MESSAGE || typeof url !== 'string' || url.length > LINK_MAX_CHARACTERS) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.host) return undefined;
  return { url: parsed.href, host: parsed.host };
}
