import { useSyncExternalStore } from 'react';
import type { HubAccount, HubAccountState } from '../../api/platform/platform';

const noChanges = () => () => undefined;
const noState = () => undefined;

/** Where the person's account with their team's hub stands, followed while mounted. */
export function useHubAccount(hub: HubAccount | undefined): HubAccountState | undefined {
  const state = hub?.state ?? noState;
  return useSyncExternalStore(hub?.subscribe ?? noChanges, state, state);
}

/** The app offers the team where its account signs in itself, or is signed in already. */
export function offersTeam(hub: HubAccount, state: HubAccountState | undefined): boolean {
  return Boolean(hub.signIn) || state?.status.state === 'SIGNED_IN';
}
