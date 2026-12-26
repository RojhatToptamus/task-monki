import { describe, expect, it } from 'vitest';
import { LARGE_ICONS, SMALL_ICONS, type IconDrawing } from './iconSet';

/** A sign has the size its meaning needs; everything else shows a thing and shares one height. */
const SIGNS = new Set(['close', 'plus', 'check', 'chevron-down', 'chevron-right', 'chevron-up', 'chevron-left', 'back', 'forward', 'send', 'down', 'stop', 'more', 'quote']);

/** The points of a path, close enough together to say how far it reaches. Every arc in the set is a part of a circle. */
function points(path: string): Array<[number, number]> {
  const tokens = path.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+)/g) ?? [];
  const found: Array<[number, number]> = [];
  let [x, y, startX, startY, at, command] = [0, 0, 0, 0, 0, ''];
  const read = (count: number) => tokens.slice(at, (at += count)).map(Number);
  while (at < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[at]!)) command = tokens[at++]!;
    const relative = command === command.toLowerCase();
    const kind = command.toUpperCase();
    const place = (values: number[]) => values.map((value, index) => value + (relative ? (index % 2 ? y : x) : 0));
    if (kind === 'Z') [x, y] = [startX, startY];
    else if (kind === 'H') x = read(1)[0]! + (relative ? x : 0);
    else if (kind === 'V') y = read(1)[0]! + (relative ? y : 0);
    else if (kind === 'C' || kind === 'S') {
      const bend = place(read(kind === 'C' ? 6 : 4));
      const [ax, ay, bx, by, endX, endY] = (kind === 'C' ? bend : [x, y, ...bend]) as [number, number, number, number, number, number];
      for (let t = 0; t <= 1; t += 1 / 16) {
        const [first, second, third, fourth] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
        found.push([first * x + second * ax + third * bx + fourth * endX, first * y + second * ay + third * by + fourth * endY]);
      }
      [x, y] = [endX, endY];
    } else if (kind === 'A') {
      const [radius, , , large, sweep] = read(5);
      const [endX, endY] = place(read(2)) as [number, number];
      found.push(...arc([x, y], radius!, large === 1, sweep === 1, [endX, endY]));
      [x, y] = [endX, endY];
    } else {
      [x, y] = place(read(2)) as [number, number];
      if (kind === 'M') {
        [startX, startY] = [x, y];
        command = relative ? 'l' : 'L';
      }
    }
    found.push([x, y]);
  }
  return found;
}

function arc([x0, y0]: [number, number], radius: number, large: boolean, sweep: boolean, [x1, y1]: [number, number]): Array<[number, number]> {
  const half = Math.hypot(x1 - x0, y1 - y0) / 2;
  if (!half) return [];
  const r = Math.max(radius, half);
  const away = Math.sqrt(r * r - half * half) * (large === sweep ? -1 : 1);
  const cx = (x0 + x1) / 2 - (away * (y1 - y0)) / (2 * half);
  const cy = (y0 + y1) / 2 + (away * (x1 - x0)) / (2 * half);
  const from = Math.atan2(y0 - cy, x0 - cx);
  let turn = Math.atan2(y1 - cy, x1 - cx) - from;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  return Array.from({ length: 17 }, (_, step) => [cx + r * Math.cos(from + (turn * step) / 16), cy + r * Math.sin(from + (turn * step) / 16)]);
}

function reach(drawing: IconDrawing) {
  const all = drawing.flatMap(([, path]) => points(path));
  const [xs, ys] = [all.map(([x]) => x), all.map(([, y]) => y)];
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

describe('the drawings of the icon set', () => {
  // A drawing that is too large, too small or off its middle makes a row of icons look uneven.
  it.each([
    { name: 'large', icons: Object.entries(LARGE_ICONS), grid: 20, height: 14, pixels: 16 },
    { name: 'small', icons: Object.entries(SMALL_ICONS), grid: 16, height: 11, pixels: 13 }
  ])('keeps every $name drawing in its box, in the middle, and as high as the others', ({ icons, grid, height, pixels }) => {
    const wrong = icons.flatMap(([name, drawing]) => {
      const { left, right, top, bottom } = reach(drawing);
      const unit = pixels / grid;
      const off = Math.hypot((left + right - grid) / 2, (top + bottom - grid) / 2) * unit;
      return [
        ...(Math.min(left, top) < 1 || Math.max(right, bottom) > grid - 1 ? [`${name} leaves its box`] : []),
        ...(off > 0.35 ? [`${name} is ${off.toFixed(2)} px off the middle`] : []),
        ...(!SIGNS.has(name) && Math.abs(bottom - top - height) > 2 ? [`${name} is ${(bottom - top).toFixed(1)} high`] : [])
      ];
    });
    expect(wrong).toEqual([]);
  });
});
