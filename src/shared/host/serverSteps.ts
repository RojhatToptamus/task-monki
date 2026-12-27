import type { GitHostOperation } from '../gitHost';
import type { OperationName } from './operations';

/**
 * The steps of a server's page that reach GitHub, and what each may do there. The app opens a stream for
 * each one (`GitHubSteps`), and the server has no other way to ask. All others work without GitHub, or
 * the page leaves them to GitHub's own pages.
 */
export const SERVER_STEPS = {
  getGitHubRepository: 'READ',
  inspectDesignRepository: 'READ',
  inspectWorktreePreparation: 'READ',
  mergePullRequestUpdate: 'READ',
  refreshGitHub: 'READ',
  readPullRequestCheckLogs: 'READ',
  createPullRequest: 'PUSH'
} as const satisfies Partial<Record<OperationName, 'READ' | 'PUSH'>>;
export type ServerStep = keyof typeof SERVER_STEPS;

export function isServerStep(op: unknown): op is ServerStep {
  return typeof op === 'string' && Object.hasOwn(SERVER_STEPS, op);
}

/** These read the bases of a new task, and also work on what the server holds. */
export const WITHOUT_GITHUB: ReadonlySet<string> = new Set<ServerStep>(['inspectDesignRepository', 'inspectWorktreePreparation']);

/** What a step is about: its task, its project, or the repository that it gets. */
export function stepSubject(input: unknown): string {
  const { taskId, repositoryId, repository } = (input ?? {}) as { taskId?: unknown; repositoryId?: unknown; repository?: unknown };
  return String(taskId ?? repositoryId ?? repository ?? '');
}

/** The path of a step's stream. */
export function stepPath(op: ServerStep, subject: string): string {
  return `/step/${op}/${encodeURIComponent(subject)}`;
}

/** The server's first question of a step: may it use this repository? */
export interface StepQuestion {
  owner: string;
  name: string;
  operation: GitHostOperation;
}

export type StepAnswer =
  | { login?: string; fork: boolean }
  /** `NOT_ALLOWED`: the person did not say yes to this repository on this server. */
  | { refusal: 'NOT_CONNECTED' | 'EXPIRED' | 'UNAVAILABLE' | 'NOT_ALLOWED' }
  /** Why GitHub does not serve it, for the person. */
  | { message: string };
