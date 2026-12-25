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
  return command.op === 'sendChatMessage' && field(command, 'side') === undefined ? field(command, 'text') : undefined;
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

const ACTIONS: Readonly<Record<string, string>> = {
  stopChat: 'Stop',
  cancelRun: 'Stop',
  editChatMessage: 'Your change to a waiting message',
  resumeChat: 'Resume',
  goBackInChat: 'Going back',
  respondToInteraction: 'Your answer',
  startApplicationPreview: 'Starting the preview',
  approveApplicationPreview: 'Your approval',
  stopApplicationPreview: 'Stopping the preview'
};

/** Why the last kept action other than a message was not done, naming the action. */
export function keptFailure(kept: KeptCommands): string | undefined {
  const last = kept.failed.filter(({ command }) => !messageText(command)).at(-1);
  if (!last) return undefined;
  const action = Object.hasOwn(ACTIONS, last.command.op) ? ACTIONS[last.command.op] : 'Your last action';
  return `${action}: ${last.error.charAt(0).toLowerCase()}${last.error.slice(1)}`;
}
