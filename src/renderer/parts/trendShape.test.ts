import { describe, expect, it } from 'vitest';
import { trendLabels, trendPlaces } from './trendShape';

const at = (hour: number) => new Date(Date.UTC(2027, 0, 4, hour)).toISOString();

describe('a number over time', () => {
  it('has one place for one reading, so that it looks like no history', () => {
    expect(trendPlaces([{ at: at(8), value: 1.6 }], 1).places).toHaveLength(1);
  });

  it('never lets the target run through the name of a point', () => {
    const { places, target } = trendPlaces([{ at: at(8), value: 1.6 }, { at: at(10), value: 0.2 }], 1);
    // Without the target the name stands close over the line, which is where the target lies here.
    const [free] = trendLabels(places, [places[1]!]);
    const [label] = trendLabels(places, [places[1]!], target);
    expect(free!.y).toBeGreaterThan(target!);
    expect(label).toMatchObject({ side: 'end', shown: true, y: target });
    // One that is far away moves nothing.
    expect(trendLabels(places, [places[1]!], -40)[0]!.y).toBe(free!.y);
  });
});
