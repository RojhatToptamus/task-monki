import { HostError } from '../shared/host/errors';
import type { Access, OperationSpec } from '../shared/host/operations';

/**
 * Who holds a session: Electron main's own client, a renderer on the host's own computer, or a window
 * on another one (`remote`). Fixed when the session connects.
 */
export type HostSessionKind = 'shell' | 'renderer' | 'remote';

/**
 * Refuses an operation a session may not call. The renderer's port is the capability: whoever holds
 * it is this computer's owner, who calls everything but main's own operations (`shell`) and what
 * only a team's hub composes.
 */
export function authorize(spec: OperationSpec<unknown, unknown, unknown>, session: HostSessionKind, input: unknown): void {
  if (spec.remote?.hubComposed) throw new HostError('NOT_AUTHORIZED', 'Only a hub sends this.');
  if (spec.access === ('shell' satisfies Access) && session !== 'shell') {
    throw new HostError('NOT_AUTHORIZED', 'Only Task Monki itself may call this.');
  }
  if (session === 'remote' && spec.needsScreen(input)) throw new HostError('NOT_FOUND', 'This works only on the computer that it runs on.');
}
