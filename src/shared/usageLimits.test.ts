import { describe, expect, it } from 'vitest';
import { nearUsageLimit, type AgentUsageWindow } from './usageLimits';

const NOW = Date.parse('2027-01-04T10:00:00Z');
const window = (usedPercent: number, hours: number, model?: string): AgentUsageWindow => ({
  usedPercent, resetsAt: new Date(NOW + hours * 3_600_000).toISOString(), ...(model ? { model } : {})
});

describe('the limit that a person sees', () => {
  it.each([
    ['nothing while there is enough', [window(89, 2), window(50, 90)], undefined],
    ['the one nearly used up', [window(91, 2), window(50, 90)], 2],
    ['the fuller of two', [window(92, 2), window(97, 90)], 90],
    ['of two that are used up the one that ends later: until then no turn runs', [window(100, 2), window(104, 90)], 90],
    ['nothing of a window that started again meanwhile', [window(99, -1)], undefined],
    ['nothing of another model\'s own limit', [window(99, 90, 'Opus')], undefined],
    ['the chosen model\'s own limit', [window(99, 90, 'Fable')], 90],
    ['nothing where the agent says nothing', undefined, undefined]
  ])('is %s', (_what, windows, hours) => {
    expect(nearUsageLimit(windows, 'Fable 5.2', NOW)?.resetsAt).toBe(hours === undefined ? undefined : new Date(NOW + hours * 3_600_000).toISOString());
  });
});
