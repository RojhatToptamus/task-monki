import { taskCreateInput, type RunnerCreation, type RunnerTaskInput } from './runnerTask';

/** Sends a creation to a runner as the person; resolves once the runner applied it or the hub keeps it for the runner. */
export type SendCreation = (hostId: string, creation: RunnerCreation) => Promise<void>;

/** A task a creation made, by its runner and its id. */
export interface CreatedTask {
  hostId: string;
  taskId: string;
}

export interface RunnerTaskCreation {
  /**
   * Creates a task on a runner. After no answer, the same text and repository go out as the
   * same creation, which the hub takes once; after an answer, or with other text, a new one does.
   */
  create(input: RunnerTaskInput, hostId: string, send: SendCreation): Promise<CreatedTask>;
  /** Sends the creation that got no answer again, as it went: its own task, its own text, its own runner. */
  resend(send: SendCreation): Promise<CreatedTask>;
  /** The creation that got no answer, which may be on the runner. */
  pending(): RunnerTaskInput | undefined;
}

/**
 * Creates tasks on a runner through the hub: a
 * creation whose answer was lost is sent again as the same one, under the same task id, rather
 * than as a second task the whole team sees. `unanswered` tells a lost answer (the hub out of
 * reach, the runner not answering in time) from a refusal. Each resolves with the new task's id,
 * and rejects with why the runner did not apply it. Held where the draft is held, so a creation
 * outlives its form.
 */
export function runnerTaskCreation(unanswered: (caught: unknown) => boolean): RunnerTaskCreation {
  let waiting: { key: string; input: RunnerTaskInput; hostId: string; create: RunnerCreation } | undefined;
  const keyOf = (input: RunnerTaskInput) => JSON.stringify([input.title.trim(), input.prompt.trim(), input.repositoryId, input.issue ?? null, input.pullRequest ?? null, input.choice ?? null]);
  // A creation waits only once its send ended without an answer: one still under way is not lost.
  const send = async (input: RunnerTaskInput, hostId: string, create: RunnerCreation, through: SendCreation) => {
    try {
      await through(hostId, create);
      waiting = undefined;
      return { hostId, taskId: create.input.taskId };
    } catch (caught) {
      waiting = unanswered(caught) ? { key: keyOf(input), input, hostId, create } : undefined;
      throw caught;
    }
  };
  return {
    create(input, hostId, through) {
      const same = waiting?.key === keyOf(input) ? waiting : undefined;
      return send(input, same?.hostId ?? hostId, same?.create ?? taskCreateInput(input), through);
    },
    resend(through) {
      if (!waiting) return Promise.reject(new Error('Nothing waits to be sent again.'));
      return send(waiting.input, waiting.hostId, waiting.create, through);
    },
    pending: () => waiting?.input
  };
}
