import { describe, expect, it } from 'vitest';
import { trendNames, trendPlaces } from './trendShape';

const at = (hour: number) => new Date(Date.UTC(2027, 0, 4, hour)).toISOString();

describe('a number over time', () => {
  it('has one place for one reading, so that it looks like no history', () => {
    expect(trendPlaces([{ at: at(8), value: 1.6 }], 1).places).toHaveLength(1);
  });

  it('gives each of the two newest points a line for its name, towards the side with more room', () => {
    const points = [{ x: 10, y: 0 }, { x: 40, y: 20 }, { x: 95, y: 60 }];
    expect(trendNames(points)).toEqual([
      { side: 'start', line: 1, shown: false }, { side: 'start', line: 1, shown: true }, { side: 'end', line: 0, shown: true }
    ]);
  });
});
