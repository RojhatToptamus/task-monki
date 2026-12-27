import type { AgentUsageWindow } from '../../../shared/usageLimits';
import { withLimitEnd } from '../../../shared/turnFailure';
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
      return [{ usedPercent, resetsAt: new Date(meter.resetsAt).toISOString(), ...(model ? { model } : {}) }];
    });
  });
}

/** An error's words, with the end of the limit that stopped the turn where the agent names it. */
export function acpFailureWords(cause: unknown, words: string): string {
  if (!(cause instanceof AcpRpcError) || cause.code !== ACP_QUOTA_EXCEEDED_CODE) return words;
  const until = record(cause.data)?.resetsAt;
  return typeof until === 'string' ? withLimitEnd(words, until) : words;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
