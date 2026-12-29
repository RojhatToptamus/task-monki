import { describe, expect, it } from 'vitest';
import { leftOfLongest, nearUsageLimit, type AgentUsageWindow } from './usageLimits';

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

describe('what is left of the longest window', () => {
  const long = (usedPercent: number, minutes: number, hours = 50, model?: string) => ({ ...window(usedPercent, hours, model), minutes });
  it.each([
    ['does not mind a short one that is nearly used up', [long(95, 300, 2), long(40, 10_080)], 60],
    ['counts the fuller of two that are as long, one of them this model\'s own', [long(40, 10_080), long(70, 10_080, 50, 'Fable'), long(99, 10_080, 50, 'Opus')], 30],
    ['is all of it once the window started again', [long(95, 10_080, -1)], 100],
    ['is the least where no window says how long it is', [window(95, 2), window(40, 90)], 5],
    ['is not known where the agent says nothing', undefined, undefined]
  ])('%s', (_what, windows, left) => {
    expect(leftOfLongest(windows, 'Fable 5.2', NOW)).toBe(left);
  });
});
