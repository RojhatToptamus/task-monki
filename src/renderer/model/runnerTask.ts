import type { TaskModelChoice } from '../../shared/collab/domain';
import type { RemoteCreateTaskInput, RemoteOpenPullRequestInput } from '../../shared/host/operations/remoteInputs';
import { LINK_LIMITS } from '../../shared/host/validation';
import type { RunnerPresence } from '../../shared/teamAdmin';
import { taskTextBlock } from './newTaskReasons';
import { runnerPresenceWord } from './team';

/** A runner of the person's teams, as the hub lists it for those who may create a task there: a place a task runs. */
export interface RunnerSource {
  hostId: string;
  organizationId: string;
  name: string;
  state: 'ONLINE' | 'OFFLINE';
  /** Why it is away and when it was last heard, as the hub says it. */
  offline?: RunnerPresence['offline'];
  lastSeenAt?: string | null;
}

/**
 * A task to create on a runner: from a description; from one of its GitHub repository's issues, with
 * instructions that may be empty; or a pull request opened as one, under its title.
 */
export interface RunnerTaskInput {
  title: string;
  prompt: string;
  repositoryId: string;
  /** Its `owner/name` as the team's list shows it, which the hub checks. */
  repositoryName: string;
  issue?: number;
  pullRequest?: number;
  /** The model chosen in New task, which the runner resolves for its creator. */
  choice?: TaskModelChoice;
}

/** What creates it, as the hub takes it: the operation, and its input under the task id the hub reserves. */
export type RunnerCreation =
  | { op: 'createTask'; input: RemoteCreateTaskInput }
  | { op: 'openPullRequest'; input: RemoteOpenPullRequestInput };

/** The runners a task in a team's repository can run on: that team's, in the hub's order. */
export function teamRunners<R extends RunnerSource>(runners: readonly R[], organizationId: string | undefined): R[] {
  return runners.filter((runner) => runner.organizationId === organizationId);
}

/**
 * The runner a task in a team's repository opens on: the first that is online, so the form opens on
 * one that can take the task. The form takes it once and keeps it: a choice never moves on its own.
 */
export function defaultRunner(runners: readonly RunnerSource[]): string | undefined {
  return (runners.find((runner) => runner.state === 'ONLINE') ?? runners[0])?.hostId;
}

/** Where a runner task is to go: whether its repository is chosen, its team's runners, and the one chosen among them. */
export interface RunnerPlace {
  repositoryChosen: boolean;
  runners: readonly RunnerSource[];
  runner?: RunnerSource;
}

/**
 * Why a task cannot be created in the chosen repository and place now, in the few words said beside
 * the actions, or nothing when it can. A team with no runner, a runner no longer listed, or one that
 * is away, holds the task rather than letting it go elsewhere; the hub refuses text over its limits,
 * which a draft written for This computer may carry.
 */
export function runnerTaskBlock(place: RunnerPlace, title: string, prompt: string, options: { promptOptional?: boolean } = {}): string | undefined {
  const { runner } = place;
  if (!place.repositoryChosen) return 'Choose a repository';
  if (!runner) return place.runners.length === 0 ? 'No runner' : 'Choose a runner';
  // Away, in the runner's one vocabulary: "build-02 is unreachable", "build-02 is stopped".
  if (runner.state === 'OFFLINE') return `${runner.name} is ${runnerPresenceWord({ ...runner, lastSeenAt: runner.lastSeenAt ?? null }).toLowerCase()}`;
  if (title.trim().length > LINK_LIMITS.titleCharacters) return 'Title too long';
  if (prompt.trim().length > LINK_LIMITS.instructionCharacters) return 'Description too long';
  // Beside an issue the instructions are optional: the platform's text says what to do.
  return options.promptOptional && title.trim() ? undefined : taskTextBlock(title, prompt);
}

/**
 * What creates a task on a runner, as both clients send it to the hub: the new
 * task's id, which the hub reserves in the directory, and its text, trimmed, in the team's
 * repository (`github:<id>` and its `owner/name`); a pull request by its number, under its title.
 */
export function taskCreateInput(input: RunnerTaskInput): RunnerCreation {
  const taskId = crypto.randomUUID();
  const title = input.title.trim();
  const chosen = input.choice ? { choice: input.choice } : {};
  if (input.pullRequest !== undefined) {
    return {
      op: 'openPullRequest',
      input: { taskId, repositoryId: input.repositoryId, repositoryName: input.repositoryName, number: input.pullRequest, ...(title ? { title } : {}), ...chosen }
    };
  }
  return {
    op: 'createTask',
    input: {
      taskId, title, prompt: input.prompt.trim(), repositoryId: input.repositoryId, repositoryName: input.repositoryName,
      ...(input.issue !== undefined ? { issue: input.issue } : {}), ...chosen
    }
  };
}
