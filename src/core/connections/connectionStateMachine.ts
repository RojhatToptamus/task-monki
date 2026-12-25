import type { ConnectionErrorCode, ConnectionKind, ConnectionSignInMethod, ConnectionState } from '../../shared/connections';
import { UserFacingError } from '../../shared/userFacingError';

/** How long a sign-in may wait for the person before it is cancelled. */
export const SIGN_IN_TIMEOUT_MS: Readonly<Record<ConnectionSignInMethod, number>> = {
  DEVICE_CODE: 15 * 60_000,
  BROWSER: 10 * 60_000
};

/** What moves a connection from one state to the next. */
export type ConnectionEvent =
  /**
   * A sign-in started. `connecting` belongs to the sign-in's process and is never stored, so a
   * Cancel or its time returns the connection to the state it is stored in, where it was before.
   */
  | { type: 'SIGN_IN_STARTED' }
  /** The runtime reported an account: by a sign-in, a check or a key's account reading. */
  | { type: 'ACCOUNT_READ' }
  /** The runtime reported no account, a refresh failed, or a turn was refused for sign-in. */
  | { type: 'SIGNED_OUT' }
  | { type: 'FAILED'; code: ConnectionErrorCode }
  /** The person disconnected: its turns stop, and once they have it is `disconnected`. */
  | { type: 'DISCONNECT_STARTED' }
  | { type: 'DISCONNECTED' };

export class ConnectionTransitionError extends UserFacingError {
  override readonly name = 'ConnectionTransitionError';
}

/**
 * The state after `event`, or a refusal where there is no such step: a system connection is never
 * signed in or out by Task Monki, a connected one is not signed in again, and only a sign-in in
 * progress ends one.
 */
export function nextConnectionState(
  kind: ConnectionKind,
  state: ConnectionState,
  event: ConnectionEvent
): { state: ConnectionState; errorCode?: ConnectionErrorCode } {
  const system = kind === 'system';
  switch (event.type) {
    case 'SIGN_IN_STARTED':
      if (system) throw new ConnectionTransitionError('Task Monki never signs in your own login. Sign in with the runtime itself.');
      if (state === 'connecting') throw new ConnectionTransitionError('A sign-in is already in progress.');
      if (state === 'connected') throw new ConnectionTransitionError('This connection is signed in. Disconnect it first.');
      if (state === 'revoked') throw new ConnectionTransitionError('This connection is disconnecting.');
      return { state: 'connecting' };
    case 'ACCOUNT_READ':
      if (state === 'revoked') return { state };
      return { state: 'connected' };
    case 'SIGNED_OUT':
      if (state === 'revoked' || state === 'disconnected') return { state };
      return { state: 'expired' };
    case 'FAILED':
      if (state === 'revoked') return { state };
      return { state: 'error', errorCode: event.code };
    case 'DISCONNECT_STARTED':
      if (system) throw new ConnectionTransitionError('Task Monki never signs out your own login.');
      if (state === 'connecting') throw new ConnectionTransitionError('Cancel the sign-in first.');
      return { state: 'revoked' };
    case 'DISCONNECTED':
      if (system) throw new ConnectionTransitionError('Task Monki never signs out your own login.');
      return { state: 'disconnected' };
  }
}
