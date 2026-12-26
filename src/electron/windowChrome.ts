import type { BrowserWindowConstructorOptions } from 'electron';

/** The renderer's layout, in CSS px: the title bar, the rail beside it with its items, and the smallest window. */
export const TITLEBAR_HEIGHT = 44;
const RAIL_WIDTH = 56;
const RAIL_ITEM_WIDTH = 36;
const SMALLEST_WINDOW = { width: 880, height: 576 };
const FIRST_WINDOW = { width: 1152, height: 720 };

/** macOS draws three buttons of 14, one every 23 points. */
const MAC_BUTTON = 14;
const MAC_BUTTONS_WIDTH = 60;

/** The zoom steps a first start can take, and the layout that a full window shows with them. */
const FIRST_ZOOM_STEPS = [1.25, 1.5, 1.8, 2.16];
const FULL_WINDOW = { width: 1440, height: 810 };

interface Size { width: number; height: number }

/**
 * The renderer's zoom at the first start: the step at which a full window on this screen comes nearest
 * to one layout size. The page keeps its zoom from then on, until the person chooses another.
 */
export function firstZoomFactor(screen: Size): number {
  const wanted = Math.min(screen.width / FULL_WINDOW.width, screen.height / FULL_WINDOW.height);
  const distance = (step: number) => Math.abs(Math.log(step / wanted));
  return FIRST_ZOOM_STEPS.reduce((nearest, step) => distance(step) < distance(nearest) ? step : nearest);
}

function zoomed(size: Size, zoomFactor: number, workArea: Size): Size {
  return {
    width: Math.min(Math.round(size.width * zoomFactor), workArea.width),
    height: Math.min(Math.round(size.height * zoomFactor), workArea.height)
  };
}

/** The window that a first start opens, in window points. */
export function firstWindowSize(zoomFactor: number, workArea: Size): Size {
  return zoomed(FIRST_WINDOW, zoomFactor, workArea);
}

/** The smallest window that holds the layout at `zoomFactor`, or the screen where that is smaller. */
export function smallestWindowSize(zoomFactor: number, workArea: Size): Size {
  return zoomed(SMALLEST_WINDOW, zoomFactor, workArea);
}

export type MainWindowChromeOptions = Pick<
  BrowserWindowConstructorOptions,
  'titleBarStyle' | 'titleBarOverlay' | 'trafficLightPosition'
>;

/**
 * The buttons' place at `zoomFactor`: on the center line of the title bar's signs, and in the middle of
 * the rail. Where the rail is too narrow for that, they start where the ground of its items does.
 */
export function getMacTrafficLightPosition(zoomFactor: number): { x: number; y: number } {
  return {
    x: Math.round(Math.max((RAIL_WIDTH - RAIL_ITEM_WIDTH) / 2 * zoomFactor, (RAIL_WIDTH * zoomFactor - MAC_BUTTONS_WIDTH) / 2)),
    y: Math.round((TITLEBAR_HEIGHT * zoomFactor - MAC_BUTTON) / 2)
  };
}

/** The native window controls' overlay on Windows and Linux, as tall as the renderer's titlebar. */
export function getTitleBarOverlayHeight(zoomFactor: number): number {
  return Math.round(TITLEBAR_HEIGHT * zoomFactor);
}

export function getMainWindowChromeOptions(
  platform: NodeJS.Platform,
  zoomFactor: number
): MainWindowChromeOptions {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      // The page then knows where the buttons end, in its own pixels.
      titleBarOverlay: true,
      trafficLightPosition: getMacTrafficLightPosition(zoomFactor)
    };
  }

  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      height: getTitleBarOverlayHeight(zoomFactor)
    }
  };
}
