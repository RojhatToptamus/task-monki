import { PULL_REQUEST_DESCRIPTION_MAX_LENGTH, type GitHubCheckDetailRecord, type WorktreeRecord } from '../../shared/contracts';
import { boundCheckLog } from '../../shared/pullRequestActions';
import { UserFacingError } from '../../shared/userFacingError';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { currentGitHostCredential } from '../githost/GitHostLender';
import type { CheckLogRead, DeliveryTarget, PullRequestAddress, PullRequestSync } from '../remote/PullRequestDelivery';
import { GitHubApi } from './GitHubApi';
import { GitHubService } from './GitHubService';

/*
 * What a person's own server asks of GitHub while their page waits for a step, and both sides of it: the
 * server holds no access, so the host of the person's computer does each with its own code, in the one
 * repository of the step. Nothing the server sends becomes an address or a query.
 */

/** The names that the server's records of the answer have, and the task's branch. */
type StepWorktree = Pick<WorktreeRecord, 'taskId' | 'iterationId' | 'id' | 'branchName'>;

interface StepSteps {
  findOpenPullRequest: { ask: { worktree: StepWorktree }; answer: PullRequestSync | undefined };
  createOrFindDraftPullRequest: { ask: { worktree: StepWorktree; title: string; body: string; baseRef: string }; answer: PullRequestSync };
  viewPullRequest: { ask: { worktree: StepWorktree; number: number; feedback: boolean }; answer: PullRequestSync };
  readCheckLog: { ask: { number: number; head?: string; link: string }; answer: CheckLogRead | undefined };
}
export type StepMethod = keyof StepSteps;
/** Asks the app for one of them, on the stream of the step that `pass` belongs to. */
export type AskStep = <M extends StepMethod>(pass: string, method: M, ask: StepSteps[M]['ask']) => Promise<StepSteps[M]['answer']>;

/**
 * This computer's side, inside its loan for `repository`, where main asks it for a server (`GitHubSteps`).
 * `branches`: how the names of the task's branches begin, where the step may open a pull request.
 */
export function stepDelivery(repository: { owner: string; name: string }, branches: string | undefined, github = new GitHubService()) {
  const target: DeliveryTarget = { repository: { provider: 'GITHUB', host: 'github.com', path: `${repository.owner}/${repository.name}` } };
  const address = (number: number): PullRequestAddress => ({ number, url: `https://github.com/${repository.owner}/${repository.name}/pull/${number}` });
  // With a target, the adapter reads nothing of a checkout: this one is on the server.
  const worktree = (value: unknown): WorktreeRecord => {
    const { taskId, iterationId, id, branchName } = fields(value);
    return { taskId: text(taskId), iterationId: text(iterationId), id: text(id), branchName: text(branchName), ownership: 'MANAGED', worktreePath: '' } as WorktreeRecord;
  };
  return async (method: unknown, ask: unknown): Promise<unknown> => {
    const input = fields(ask);
    switch (method as StepMethod | 'about') {
      case 'about':
        return new GitHubApi().about(repository);
      case 'findOpenPullRequest':
        return github.findOpenPullRequest(worktree(input.worktree), target);
      case 'viewPullRequest':
        return github.viewPullRequest(worktree(input.worktree), pullRequestNumber(input.number), target, { feedback: input.feedback === true });
      case 'createOrFindDraftPullRequest': {
        const from = worktree(input.worktree);
        if (!branches || !from.branchName.startsWith(branches)) throw new UserFacingError('Only the task\'s own branch gets a pull request in this step.');
        return github.createOrFindDraftPullRequest({ worktree: from, title: text(input.title), body: text(input.body, PULL_REQUEST_DESCRIPTION_MAX_LENGTH), baseRef: text(input.baseRef), target });
      }
      case 'readCheckLog': {
        const number = pullRequestNumber(input.number);
        const read = await github.checkLogReader({} as WorktreeRecord, address(number), input.head === undefined ? undefined : text(input.head));
        const log = await read({ link: text(input.link, 2_000) } as GitHubCheckDetailRecord);
        if (!log) return undefined;
        // What a job printed is bounded and redacted before it leaves this computer. The server bounds it once
        // more, and drops the first line of a cut log.
        const bounded = boundCheckLog(log.text, redactCredentialText, log.cut);
        return { text: bounded.truncated ? `\n${bounded.text}` : bounded.text, cut: bounded.truncated } satisfies CheckLogRead;
      }
      default:
        throw new Error('The app does not do this for a server.');
    }
  };
}

/** The server's side: GitHub's delivery, whose calls the app makes. All that a step does not have, the page leaves out. */
export class StepGitHubDelivery extends GitHubService {
  constructor(private readonly ask: AskStep, private readonly forks: (pass: string) => boolean) { super(); }

  override async isFork(): Promise<boolean> {
    return this.forks(pass());
  }

  override findOpenPullRequest(worktree: WorktreeRecord): Promise<PullRequestSync | undefined> {
    return this.ask(pass(), 'findOpenPullRequest', { worktree: named(worktree) });
  }

  override async createOrFindDraftPullRequest({ worktree, title, body, baseRef }: Parameters<GitHubService['createOrFindDraftPullRequest']>[0]): Promise<PullRequestSync> {
    return this.ask(pass(), 'createOrFindDraftPullRequest', { worktree: named(worktree), title, body, baseRef: baseRef ?? await this.pullRequestBase(worktree) });
  }

  override async viewPullRequest(worktree: WorktreeRecord, selector: string | number, _target?: DeliveryTarget, { feedback = true }: { feedback?: boolean } = {}): Promise<PullRequestSync> {
    return this.ask(pass(), 'viewPullRequest', { worktree: named(worktree), number: typeof selector === 'number' ? selector : Number(/\/pull\/(\d+)$/u.exec(selector)?.[1] ?? selector), feedback });
  }

  override async checkLogReader(_worktree: WorktreeRecord, { number }: PullRequestAddress, head: string | undefined): Promise<(check: GitHubCheckDetailRecord) => Promise<CheckLogRead | undefined>> {
    const step = pass();
    return async ({ link }) => link ? this.ask(step, 'readCheckLog', { number, link, ...(head ? { head } : {}) }) : undefined;
  }
}

/** The pass of the step that this runs in. No delivery begins without one (`ServerGitHub.access`). */
function pass(): string {
  const credential = currentGitHostCredential();
  if (!credential) throw new Error('A delivery needs the step of a page.');
  return credential.token;
}

function named({ taskId, iterationId, id, branchName }: WorktreeRecord): StepWorktree {
  return { taskId, iterationId, id, branchName };
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function text(value: unknown, most = 1_000): string {
  if (typeof value !== 'string' || value.length > most) throw new Error('The server\'s question is not valid.');
  return value;
}

function pullRequestNumber(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new Error('The server\'s question is not valid.');
  return value as number;
}
