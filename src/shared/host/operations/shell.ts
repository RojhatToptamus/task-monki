import type { DesignCanvasResolvedRoute, DesignCanvasRouteIdentity } from '../../designCanvas';
import { command, id, object } from './spec';

/**
 * Electron main's own operations, for the Design canvas it shows: only main's `shell`
 * session may call them. The canvas asks for the revision it shows; a route's network
 * lease is released by its id.
 */
export const SHELL_OPERATIONS = {
  resolveDesignCanvasRoute: command<DesignCanvasRouteIdentity, DesignCanvasResolvedRoute>({ access: 'shell', parse: object('the route') }),
  releaseDesignCanvasRoute: command<string, void>({ access: 'shell', parse: id('the lease id') })
} as const;
