import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { GitHostLinkStatus } from '../../shared/gitHost';
import type { RemoteProvider } from '../../shared/remoteWork';
import type { GitHostLinksBridge } from '../api/platform/platform';

export type GitHostLinkStatuses = Partial<Record<RemoteProvider, GitHostLinkStatus>>;

/** This computer's Git host links as main holds them, their steps, and the way to their rows in Settings. */
export interface GitHostLinks extends Pick<GitHostLinksBridge, 'connect' | 'disconnect'> {
  /** Each link as it stands; none until first read. */
  statuses: GitHostLinkStatuses;
  openSettings(): void;
}

const GitHostLinksContext = createContext<GitHostLinks | undefined>(undefined);

/** The links, where main holds them: on this computer's desktop app alone. */
export function useGitHostLinks(): GitHostLinks | undefined {
  return useContext(GitHostLinksContext);
}

/**
 * Follows main's links for every page that reads them: read once, then as main says they changed, and
 * again as the person comes back to the window, since GitHub CLI signs in and out in a terminal.
 */
export function GitHostLinksProvider({ bridge, openSettings, children }: { bridge?: GitHostLinksBridge; openSettings(): void; children: ReactNode }) {
  const [statuses, setStatuses] = useState<GitHostLinkStatuses>({});
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    const put = (provider: RemoteProvider, status: GitHostLinkStatus) => {
      if (live) setStatuses((current) => ({ ...current, [provider]: status }));
    };
    const read = () => {
      for (const provider of ['GITHUB', 'GITLAB'] as const) void bridge.status(provider).then((status) => put(provider, status), () => undefined);
    };
    const stop = bridge.onStatus(put);
    read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
      stop();
    };
  }, [bridge]);
  const links = useMemo(() => (bridge ? { statuses, connect: bridge.connect, disconnect: bridge.disconnect, openSettings } : undefined), [bridge, openSettings, statuses]);
  return <GitHostLinksContext.Provider value={links}>{children}</GitHostLinksContext.Provider>;
}
