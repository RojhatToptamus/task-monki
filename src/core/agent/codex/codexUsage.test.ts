import { describe, expect, it } from 'vitest';
import { codexLimitEnd, codexUsageWindows, mergedRateLimits } from './codexUsage';
import type { RateLimitSnapshot } from './protocol/generated/v2/RateLimitSnapshot';

const RESETS = 1_798_387_711;
const limits = (more: Partial<RateLimitSnapshot>): RateLimitSnapshot => ({
  limitId: 'codex', limitName: null, normalModelSlug: null, primary: null, secondary: null, credits: null, individualLimit: null,
  spendControlReached: null, planType: null, rateLimitReachedType: null, ...more
});
const known = limits({ primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: RESETS }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: RESETS + 900 } });

describe('Codex\'s limits', () => {
  it('keep what an update leaves out, and take nothing of another product\'s limit', () => {
    const next = mergedRateLimits(known, limits({ limitId: null, primary: { usedPercent: 95, windowDurationMins: 300, resetsAt: RESETS } }));
    expect(codexUsageWindows(next).map((window) => window.usedPercent)).toEqual([95, 100]);
    expect(mergedRateLimits(known, limits({ limitId: 'other', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: RESETS } }))).toBe(known);
  });

  it('end for a stopped turn with the last of the used-up windows', () => {
    expect(codexLimitEnd(codexUsageWindows(known))).toBe(new Date((RESETS + 900) * 1000).toISOString());
    expect(codexLimitEnd(codexUsageWindows(limits({ primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null } })))).toBeUndefined();
  });
});
