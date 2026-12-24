import type { HubAccount, HubAccountState } from './platform';

const SIGNED_OUT: HubAccountState = { status: { state: 'SIGNED_OUT' } };

/** No hub: the app reaches none, and offers no team. */
export function noHubAccount(): HubAccount {
  return {
    state: () => SIGNED_OUT,
    subscribe: () => () => undefined,
    signOut: () => undefined,
    onSignedOut: () => undefined,
    openHubPage: () => undefined,
    openPreview: { kind: 'window' }
  };
}
