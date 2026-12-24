import type { DesignCanvasApi } from '../../../shared/designCanvas';
import type { TaskMonkiDesktopBridge } from '../../../shared/desktopBridge';
import type { TaskManagerShellApi } from '../../../shared/shell';

/**
 * The page's window as the desktop's preload leaves it: its bridges to main. Only the
 * platform objects see this type; the rest of the renderer's `Window` has no bridge, so code
 * elsewhere that reaches for one does not compile.
 */
export interface DesktopWindow extends Window {
  /** This computer's host port and the native actions; absent in a browser. */
  taskMonkiDesktop?: TaskMonkiDesktopBridge;
  taskManagerShell?: TaskManagerShellApi;
  designCanvas?: DesignCanvasApi;
}

/** This page's window, with whatever bridges the preload gave it. */
export const pageWindow = (): DesktopWindow => window;
