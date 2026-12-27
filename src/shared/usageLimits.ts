/** One time window in which an account may use only so much of an agent, as the agent reports it. */
export interface AgentUsageWindow {
  usedPercent: number;
  /** When it starts again. */
  resetsAt: string;
  /** The one model it counts, by a word of its name; absent where it counts all of them. */
  model?: string;
}

/**
 * From here on a person sees it. A tenth of the shortest window, five hours, is half an hour: about one long
 * turn. Before that nothing would change what they do next.
 */
export const USAGE_SHOWN_FROM = 90;

/** The window that stops the next turn first: the fullest of those nearly used up, and of two equal ones the longer. */
export function nearUsageLimit(windows: readonly AgentUsageWindow[] | undefined, model: string | undefined, now = Date.now()): AgentUsageWindow | undefined {
  return windows
    ?.filter((window) => window.usedPercent >= USAGE_SHOWN_FROM && Date.parse(window.resetsAt) > now &&
      (!window.model || Boolean(model?.toLocaleLowerCase().includes(window.model.toLocaleLowerCase()))))
    .sort((left, right) => Math.min(100, right.usedPercent) - Math.min(100, left.usedPercent) || Date.parse(right.resetsAt) - Date.parse(left.resetsAt))[0];
}
