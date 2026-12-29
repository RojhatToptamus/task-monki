import type { AgentUsageWindow } from '../../../shared/usageLimits';
import type { RateLimitSnapshot } from './protocol/generated/v2/RateLimitSnapshot';

/** The limit that Codex's own turns count against. Others belong to other products, or to one model's reserve. */
const CODEX_LIMIT_ID = 'codex';

/** The latest snapshot with an update: Codex sends only what it knows then, and null is not "nothing used". */
export function mergedRateLimits(known: RateLimitSnapshot | undefined, update: RateLimitSnapshot): RateLimitSnapshot | undefined {
  if (update.limitId !== null && update.limitId !== CODEX_LIMIT_ID) return known;
  return { ...update, primary: update.primary ?? known?.primary ?? null, secondary: update.secondary ?? known?.secondary ?? null };
}

export function codexUsageWindows(limits: Pick<RateLimitSnapshot, 'primary' | 'secondary'> | undefined): AgentUsageWindow[] {
  return [limits?.primary, limits?.secondary].flatMap((window) => (window && Number.isFinite(window.usedPercent) && window.resetsAt
    ? [{ usedPercent: window.usedPercent, resetsAt: new Date(window.resetsAt * 1000).toISOString(), ...(window.windowDurationMins ? { minutes: window.windowDurationMins } : {}) }] : []));
}

/** When a turn can run again that a limit stopped: once the last of the used-up windows starts anew. */
export function codexLimitEnd(windows: readonly AgentUsageWindow[]): string | undefined {
  return windows.filter((window) => window.usedPercent >= 100).map((window) => window.resetsAt).sort().at(-1);
}
