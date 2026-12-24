/**
 * A command the hub keeps for an offline runner, as the person sent it: its command id, the
 * operation and its remote input.
 */
export interface KeptSource {
  id: string;
  op: string;
  input: unknown;
}

/**
 * One task's commands that the hub keeps for its offline runner, and those the runner or the
 * hub then did not apply, with why. Those still kept come back from the hub when the task opens
 * again (`kept`); why one was not applied lives in the window that heard it.
 */
export interface KeptCommands<C extends KeptSource = KeptSource> {
  waiting: readonly C[];
  failed: readonly { command: C; error: string }[];
}

export const NO_KEPT: KeptCommands<never> = { waiting: [], failed: [] };

/** A message to the agent the hub keeps for the runner, or one that never reached it, and why. */
export interface KeptMessage {
  id: string;
  text: string;
  error?: string;
}

const field = (command: KeptSource, key: string): string | undefined => {
  const value = (command.input as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' ? value : undefined;
};

/** The words a command carries to the agent, where it is a message the queue shows. */
function messageText(command: KeptSource): string | undefined {
  if (command.op !== 'queueTaskInstruction' && command.op !== 'continueRun') return undefined;
  return field(command, 'instruction');
}

/** A command the hub kept, once however often it said so. */
export function keep<C extends KeptSource>(kept: KeptCommands<C>, command: C): KeptCommands<C> {
  return kept.waiting.some((candidate) => candidate.id === command.id) ? kept : { ...kept, waiting: [...kept.waiting, command] };
}

/** The runner or the hub answered a kept command: applied, it goes; not applied, it stays with why. */
export function settle<C extends KeptSource>(kept: KeptCommands<C>, commandId: string, error: string | undefined): KeptCommands<C> {
  const command = kept.waiting.find((candidate) => candidate.id === commandId);
  if (!command) return kept;
  const waiting = kept.waiting.filter((candidate) => candidate !== command);
  return { waiting, failed: error ? [...kept.failed, { command, error }] : kept.failed };
}

/** A new command is the news now: why an earlier action failed is not, while a message that failed stays until dismissed. */
export function clearFailedActions<C extends KeptSource>(kept: KeptCommands<C>): KeptCommands<C> {
  return kept.failed.every(({ command }) => messageText(command)) ? kept
    : { ...kept, failed: kept.failed.filter(({ command }) => messageText(command)) };
}

export function dismiss<C extends KeptSource>(kept: KeptCommands<C>, commandId: string): KeptCommands<C> {
  return { ...kept, failed: kept.failed.filter(({ command }) => command.id !== commandId) };
}

/** Messages the queue shows after the runner's own: those that wait for it, then those that never reached it. */
export function keptMessages(kept: KeptCommands): KeptMessage[] {
  return [
    ...kept.waiting.flatMap((command) => {
      const text = messageText(command);
      return text ? [{ id: command.id, text }] : [];
    }),
    ...kept.failed.flatMap(({ command, error }) => {
      const text = messageText(command);
      return text ? [{ id: command.id, text, error }] : [];
    })
  ];
}

/** What a change to a queued message is: an edit, or, without words, its removal. */
function queueChange(command: KeptSource): 'edit' | 'withdraw' | 'send' | undefined {
  if (command.op === 'sendTaskInstruction') return 'send';
  if (command.op !== 'editTaskInstruction') return undefined;
  return field(command, 'instruction') === undefined ? 'withdraw' : 'edit';
}

const CHANGES = {
  edit: 'Edit waits for the runner',
  withdraw: 'Removal waits for the runner',
  send: 'Send waits for the runner'
} as const;

/** By queued message: what waits for the runner to reach it, which holds the message's controls. */
export function keptChanges(kept: KeptCommands): Record<string, string> {
  const changes: Record<string, string> = {};
  for (const command of kept.waiting) {
    const instructionId = field(command, 'id');
    const change = queueChange(command);
    if (instructionId && change) changes[instructionId] = CHANGES[change];
  }
  return changes;
}

/**
 * What waits for the runner with nothing else on screen to show it: a Continue without words, which
 * the hub keeps for the runner. A live step the runner took before it went away says so where it was
 * taken, that whether it was done is not known yet, so none is said here as waiting.
 */
export function keptNote(kept: KeptCommands, runner: string): string | undefined {
  return kept.waiting.some((command) => command.op === 'continueRun' && !messageText(command)) ? `Continue sends when ${runner} is back.` : undefined;
}

const ACTIONS: Readonly<Record<string, string>> = {
  continueRun: 'Continue',
  cancelRun: 'Stop',
  retryRun: 'Retry',
  respondToInteraction: 'Your answer',
  startApplicationPreview: 'Starting the preview',
  approveApplicationPreview: 'Your approval',
  stopApplicationPreview: 'Stopping the preview',
  sendTaskInstruction: 'Sending a queued message'
};

/** Why the last kept action other than a message was not done, naming the action. */
export function keptFailure(kept: KeptCommands): string | undefined {
  const last = kept.failed.filter(({ command }) => !messageText(command)).at(-1);
  if (!last) return undefined;
  const change = queueChange(last.command);
  const action = change === 'edit' ? 'Your change to a queued message' : change === 'withdraw' ? 'Removing a queued message'
    : Object.hasOwn(ACTIONS, last.command.op) ? ACTIONS[last.command.op] : 'Your last action';
  return `${action}: ${last.error.charAt(0).toLowerCase()}${last.error.slice(1)}`;
}
