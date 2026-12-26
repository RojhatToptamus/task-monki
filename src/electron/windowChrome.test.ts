import { describe, expect, it } from 'vitest';
import { firstWindowSize, firstZoomFactor, getMacTrafficLightPosition, smallestWindowSize } from './windowChrome';

const SCREENS = [
  ['a 14-inch laptop', 1512, 982, 1.25],
  ['a full HD screen', 1920, 1080, 1.25],
  ['a small screen', 1280, 720, 1.25],
  ['a 27-inch screen', 2560, 1440, 1.8],
  ['an ultrawide screen', 3440, 1440, 1.8],
  ['a 4K screen without scaling', 3840, 2160, 2.16],
  ['a screen turned upright', 1440, 2560, 1.25]
] as const;

describe('the first window', () => {
  it.each(SCREENS)('opens on %s at a readable size that holds the whole layout', (_, width, height, zoom) => {
    const screen = { width, height };
    expect(firstZoomFactor(screen)).toBe(zoom);
    const first = firstWindowSize(zoom, screen);
    const smallest = smallestWindowSize(zoom, screen);
    expect(first.width).toBeLessThanOrEqual(width);
    expect(first.height).toBeLessThanOrEqual(height);
    expect(Math.round(smallest.width / zoom)).toBeGreaterThanOrEqual(880);
    expect(Math.round(smallest.height / zoom)).toBeGreaterThanOrEqual(576);
    expect(first.width).toBeGreaterThanOrEqual(smallest.width);
  });

  it('lets a person who zooms in on a small screen keep a window that fits it', () => {
    expect(smallestWindowSize(2.16, { width: 1512, height: 944 })).toEqual({ width: 1512, height: 944 });
  });
});

describe('the window buttons on macOS', () => {
  it.each([1, 1.25, 1.5, 1.8, 2.16, 3])('stay on the signs of the title bar and clear of the corner at %s', (zoom) => {
    const { x, y } = getMacTrafficLightPosition(zoom);
    expect(Math.abs(y + 7 - 22 * zoom)).toBeLessThanOrEqual(0.5);
    expect(x).toBeGreaterThanOrEqual(10);
    if (zoom >= 1.8) expect(Math.abs(x + 30 - 28 * zoom)).toBeLessThanOrEqual(0.5);
  });
});
