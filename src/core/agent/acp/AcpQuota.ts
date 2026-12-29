import type { AgentUsageWindow } from '../../../shared/usageLimits';
import { blockedReason, saysBlocked, withLimitEnd } from '../../../shared/turnFailure';
import type { AcpRuntimeProfile } from './AcpRuntimeProfiles';
import { AcpRpcError } from './AcpRpcClient';

/** ACP's JSON-RPC error for a used-up quota. Its data can name when that ends. */
const ACP_QUOTA_EXCEEDED_CODE = -32003;

/**
 * The time windows in an agent's `quota/status` answer or `quota/status_update`. The method is not stable: what does
 * not read as expected is left out, and counts as nothing known. A meter without a window, such as a monthly
 * spend limit, ends at no time that a turn could wait for.
 */
export function acpUsageWindows(value: unknown, profile: Pick<AcpRuntimeProfile, 'quotaModel'>): AgentUsageWindow[] {
  return list(record(value)?.pools).flatMap((entry) => {
    const pool = record(entry);
    const model = pool && typeof pool.label === 'string' && typeof pool.poolId === 'string'
      ? profile.quotaModel?.({ poolId: pool.poolId, label: pool.label }) : undefined;
    return list(pool?.meters).flatMap((item): AgentUsageWindow[] => {
      const meter = record(item);
      if (!meter || typeof meter.window !== 'string' || typeof meter.resetsAt !== 'string' || !Number.isFinite(Date.parse(meter.resetsAt))) return [];
      const usedPercent = meter.status === 'exceeded' ? 100 : meter.usedPercent;
      if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return [];
      const minutes = minutesOf(meter.window);
      return [{ usedPercent, resetsAt: new Date(meter.resetsAt).toISOString(), ...(minutes ? { minutes } : {}), ...(model ? { model } : {}) }];
    });
  });
}

/** The length of a window such as `PT5H` or `P7D`. Months and years have none that is always the same. */
function minutesOf(duration: string): number | undefined {
  const [, weeks = 0, days = 0, hours = 0, minutes = 0] = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/u.exec(duration) ?? [];
  return ((Number(weeks) * 7 + Number(days)) * 24 + Number(hours)) * 60 + Number(minutes) || undefined;
}

/**
 * An error's words, with the end of the limit that stopped the turn where the agent names it. ACP has no error for what
 * a provider refused, so an agent can say it beside a code for something else. `redact`: what the data may show.
 */
export function acpFailureWords(cause: unknown, words: string, redact: (text: string) => string): string {
  if (!(cause instanceof AcpRpcError)) return words;
  const beside = record(cause.data)?.message;
  const blocked = [beside, cause.message].find((said): said is string => typeof said === 'string' && saysBlocked(said));
  if (blocked) return blockedReason(redact(blocked));
  if (cause.code !== ACP_QUOTA_EXCEEDED_CODE) return words;
  const until = record(cause.data)?.resetsAt;
  return typeof until === 'string' ? withLimitEnd(words, until) : words;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
