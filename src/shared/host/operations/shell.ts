import type { DesignCanvasResolvedRoute, DesignCanvasRouteIdentity } from '../../designCanvas';
import { SERVER_SYSTEMS, type ServerStepDelivery, type ServerSystem } from '../desktopHost';
import { command, id, object } from './spec';
import { oneOf } from '../validation';

/**
 * Electron main's own operations, for the Design canvas it shows and for a person's own server:
 * only main's `shell` session may call them. The canvas asks for the revision it shows; a route's network
 * lease is released by its id.
 */
export const SHELL_OPERATIONS = {
  resolveDesignCanvasRoute: command<DesignCanvasRouteIdentity, DesignCanvasResolvedRoute>({ access: 'shell', parse: object('the route') }),
  /** Builds the program of a server and answers where it is. Main sends it there, and removes it. */
  buildServerProgram: command<ServerSystem, string>({ access: 'shell', parse: (input) => oneOf(input, SERVER_SYSTEMS, 'the system') }),
  /** Does on GitHub what a server asked main for in a step of its page. */
  answerServerStep: command<ServerStepDelivery, unknown>({ access: 'shell', parse: object('the step') }),
  releaseDesignCanvasRoute: command<string, void>({ access: 'shell', parse: id('the lease id') })
} as const;
