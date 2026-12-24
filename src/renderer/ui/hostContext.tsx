import { createContext, useContext } from 'react';
import type { HostClient } from '../api/hostClient';

/**
 * The host the page works against: This computer's under its own workspace's parts, and a
 * runner's, through the hub, under a shared task's page. It has no default: a part
 * rendered without a host fails at once instead of reaching the wrong one.
 */
export const HostContext = createContext<HostClient | undefined>(undefined);

export function useHost(): HostClient {
  const host = useContext(HostContext);
  if (!host) throw new Error('This part of the app is rendered without a host.');
  return host;
}
