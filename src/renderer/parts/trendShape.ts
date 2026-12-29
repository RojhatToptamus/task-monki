export interface TrendValue { at: string; value: number }

/** Where something stands in a chart, in hundredths of its width and of its height from the top. */
export interface TrendPlace { x: number; y: number }

/** So much of the width a label can have, so two of them and the line never meet. One alone has more. */
export const labelShare = (labels: number) => (labels > 1 ? 26 : 50);
/** What a label takes over its place, with the air under it. */
const LABEL_HIGH = 34;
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

/** The height of the line over one place of its width. */
function heightAt(places: readonly TrendPlace[], x: number): number {
  const next = places.findIndex((place) => place.x >= x);
  if (next <= 0) return places[Math.max(0, next)]!.y;
  const [from, to] = [places[next - 1]!, places[next]!];
  return to.x > from.x ? from.y + ((x - from.x) / (to.x - from.x)) * (to.y - from.y) : to.y;
}

/**
 * How the name of a point stands: from it to the right, or at the end of the chart to the left, over all of the line that it
 * covers, and over the target where that would run through it. Of two that would meet, the newer one shows.
 */
export function trendLabels(places: readonly TrendPlace[], points: readonly TrendPlace[], target = Infinity): Array<{ side: 'start' | 'end'; y: number; shown: boolean }> {
  const share = labelShare(points.length);
  let free = Infinity;
  return points.map((point) => {
    const side = point.x > 100 - share ? 'end' as const : 'start' as const;
    const [from, to] = side === 'start' ? [point.x, point.x + share] : [point.x - share, point.x];
    const covered = [heightAt(places, from), heightAt(places, Math.min(100, to)), ...places.filter(({ x }) => x >= from && x <= to).map(({ y }) => y)];
    const over = Math.min(...covered);
    return { side, from, to, y: target < over && over - target < LABEL_HIGH ? target : over };
  }).reverse().map(({ from, to, ...label }) => {
    const shown = to <= free;
    if (shown) free = from;
    return { ...label, shown };
  }).reverse();
}
