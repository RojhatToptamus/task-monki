import type { RendererOperations } from '../shared/host/operations';

declare global {
  interface Window {
    /** This computer's host, or the development host, for diagnostics and checks. */
    taskMonkiHost?: RendererOperations;
  }
}

export {};
