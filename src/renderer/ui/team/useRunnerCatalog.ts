import { useEffect, useState } from 'react';
import type { AgentRuntimeCatalog } from '../../../shared/agent';
import { keep, kept } from '../kept';
import type { HubSession } from './useHubSession';

/** A runner's runtimes for a new task, as `useRunnerCatalog` reads them. */
export interface RunnerCatalogRead {
  catalog?: AgentRuntimeCatalog;
  /** It answered or could not, or there is nothing to read. */
  settled: boolean;
  /** Why the last read failed, in the hub's or the runner's words. */
  error?: string;
  /** A read asked for again is under way. */
  retrying: boolean;
  /** Reads it again. */
  retry(): void;
}

/**
 * The runtimes a new task on the runner `hostId` may take, as it answers them through the hub:
 * as last read, then read while it is online, again when it comes back, and again on `retry`. `settled`
 * once it answered or could not, or there is nothing to read. A read that failed keeps its cause until it is
 * read again, so New task says it where the model would be.
 */
export function useRunnerCatalog(session: HubSession | undefined, hostId: string | undefined): RunnerCatalogRead {
  const online = Boolean(session && hostId && session.runners.some((runner) => runner.hostId === hostId && runner.state === 'ONLINE'));
  // The runner's client changes only with what the page decides from, so a directory read asks nothing again.
  const client = session && hostId && online ? session.host(hostId) : undefined;
  const hub = session?.client;
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ client: object; attempt: number; catalog?: AgentRuntimeCatalog; error?: string }>();
  useEffect(() => {
    if (!client) return undefined;
    let current = true;
    void (async () => client.remote.getAgentRuntimeCatalog({}))().then((catalog) => {
      if (hub) keep(hub, `runner catalog ${hostId}`, catalog);
      if (current) setRead({ client, attempt, catalog });
    }, (caught: unknown) => {
      if (current) setRead({ client, attempt, error: caught instanceof Error && caught.message ? caught.message : 'The runner did not answer.' });
    });
    return () => {
      current = false;
    };
  }, [client, hub, hostId, attempt]);
  const retry = () => setAttempt((value) => value + 1);
  if (!client) return { settled: true, retrying: false, retry };
  if (read?.client !== client) {
    const catalog = hub ? kept<AgentRuntimeCatalog>(hub, `runner catalog ${hostId}`) : undefined;
    return { ...(catalog ? { catalog } : {}), settled: Boolean(catalog), retrying: false, retry };
  }
  return {
    ...(read.catalog ? { catalog: read.catalog } : {}), ...(read.error ? { error: read.error } : {}),
    settled: true, retrying: read.attempt !== attempt, retry
  };
}
