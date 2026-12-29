/** One time window in which an account may use only so much of an agent, as the agent reports it. */
export interface AgentUsageWindow {
  usedPercent: number;
  /** When it starts again. */
  resetsAt: string;
  /** How long it is; absent where the agent does not say. */
  minutes?: number;
  /** The one model it counts, by a word of its name; absent where it counts all of them. */
  model?: string;
}

/**
 * From here on a person sees it. A tenth of the shortest window, five hours, is half an hour: about one long
 * turn. Before that nothing would change what they do next.
 */
export const USAGE_SHOWN_FROM = 90;

/** `model`: its name, as a person reads it. */
function countsModel(window: AgentUsageWindow, model: string | undefined): boolean {
  return !window.model || Boolean(model?.toLocaleLowerCase().includes(window.model.toLocaleLowerCase()));
}

/** The longest window that counts this model, of several the fullest, with the percent that are left of it. */
export function longestWindow(windows: readonly AgentUsageWindow[] | undefined, model: string | undefined, now = Date.now()): AgentUsageWindow & { left: number } | undefined {
  const used = (window: AgentUsageWindow) => (Date.parse(window.resetsAt) > now ? window.usedPercent : 0);
  const longest = windows?.filter((window) => countsModel(window, model))
    .sort((left, right) => (right.minutes ?? 0) - (left.minutes ?? 0) || used(right) - used(left))[0];
  return longest && { ...longest, left: Math.max(0, 100 - used(longest)) };
}

/** How many percent are left of it; nothing where the agent does not say. */
export function leftOfLongest(windows: readonly AgentUsageWindow[] | undefined, model: string | undefined, now = Date.now()): number | undefined {
  return longestWindow(windows, model, now)?.left;
}

/** The window that nothing is left of, of several the one that ends last: until then no turn runs. */
export function usedUpWindow(windows: readonly AgentUsageWindow[] | undefined, model: string | undefined, now = Date.now()): AgentUsageWindow | undefined {
  const near = nearUsageLimit(windows, model, now);
  return near && near.usedPercent >= 100 ? near : undefined;
}

/** The window that stops the next turn first: the fullest of those nearly used up, and of two equal ones the longer. */
export function nearUsageLimit(windows: readonly AgentUsageWindow[] | undefined, model: string | undefined, now = Date.now()): AgentUsageWindow | undefined {
  return windows
    ?.filter((window) => window.usedPercent >= USAGE_SHOWN_FROM && Date.parse(window.resetsAt) > now && countsModel(window, model))
    .sort((left, right) => Math.min(100, right.usedPercent) - Math.min(100, left.usedPercent) || Date.parse(right.resetsAt) - Date.parse(left.resetsAt))[0];
}
