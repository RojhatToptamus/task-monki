export interface TrendValue { at: string; value: number }

/** Where something stands in a chart, in hundredths of its width and of its height from the top. */
export interface TrendPlace { x: number; y: number }

/** So many of the newest points show their names, each on a line of its own over the chart, so none cuts another. */
export const NAMED = 2;
/** Room over and under the line, so that its highest place is not cut. */
const AIR = 4;

/** Numbers as places on a line, by their time. A target is part of the height, so the line always shows how far it is. */
export function trendPlaces(values: readonly TrendValue[], target?: number): { places: TrendPlace[]; target?: number } {
  const times = values.map(({ at }) => Date.parse(at));
  const [first, last] = [Math.min(...times), Math.max(...times)];
  const heights = [...values.map(({ value }) => value), ...(target === undefined ? [] : [target])];
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  const x = (time: number) => (last > first ? ((time - first) / (last - first)) * 100 : 0);
  const y = (value: number) => (high > low ? AIR + ((high - value) / (high - low)) * (100 - 2 * AIR) : 50);
  const places = values.map(({ value }, index) => ({ x: x(times[index]!), y: y(value) }));
  return { places, ...(target === undefined ? {} : { target: y(target) }) };
}

/** Where the name of a point stands: over it, to the side that has more room, and in which line. The newest is nearest to the chart. */
export function trendNames(points: readonly TrendPlace[]): Array<{ side: 'start' | 'end'; line: number; shown: boolean }> {
  return points.map(({ x }, index) => {
    const line = points.length - 1 - index;
    return { side: x > 50 ? 'end' as const : 'start' as const, line: Math.min(line, NAMED - 1), shown: line < NAMED };
  });
}
