import { useCallback, useEffect, useState } from 'react';
import type { SignedInDevice, TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { useKept } from '../kept';
import type { HubSession } from './useHubSession';

const NO_CLIENT = {};

export interface TeamAdmin {
  /** Each of the person's teams, as the hub shows it to them. */
  teams: readonly TeamView[];
  devices: readonly SignedInDevice[];
  /** Why the teams could not be read. */
  error?: string;
  /** Makes one change at the hub, then reads the teams and devices again; rejects with the hub's answer. */
  change(work: (client: HubClient) => Promise<unknown>): Promise<void>;
}

/**
 * Settings' view of the person's teams and devices, read while Account or a team is open,
 * and again after each change made here, when the hub says its directory changed (a runner came
 * or went, someone joined or renamed themself), or when the person's teams or roles change.
 */
export function useTeamAdmin(session: HubSession | undefined): TeamAdmin | undefined {
  const client = session?.client;
  const subscribe = session?.subscribe;
  const memberships = session?.member?.memberships.map((membership) => `${membership.organizationId} ${membership.role}`).join('\n');
  const [read, takeRead] = useKept<{ teams: TeamView[]; devices: SignedInDevice[] }>(client ?? NO_CLIENT, 'team admin');
  const [failed, setFailed] = useState<{ client: HubClient; error: string }>();
  const [reads, setReads] = useState(0);
  useEffect(() => subscribe?.({
    signal: (signal) => {
      if (signal.kind === 'directory' || signal.kind === 'connected') setReads((count) => count + 1);
    }
  }), [subscribe]);
  useEffect(() => {
    if (!client || memberships === undefined) return;
    let current = true;
    const organizations = memberships ? memberships.split('\n').map((line) => line.split(' ')[0]!) : [];
    Promise.all([Promise.all(organizations.map((organizationId) => client.team(organizationId))), client.devices()]).then(
      ([teams, devices]) => {
        if (!current) return;
        setFailed(undefined);
        takeRead({ teams, devices });
      },
      (caught: unknown) => {
        if (current) setFailed({ client, error: caught instanceof Error ? caught.message : 'The team could not be read.' });
      }
    );
    return () => {
      current = false;
    };
  }, [client, memberships, reads, takeRead]);
  const change = useCallback(async (work: (client: HubClient) => Promise<unknown>) => {
    if (!client) return;
    try {
      await work(client);
    } finally {
      setReads((count) => count + 1);
    }
  }, [client]);
  const error = failed && failed.client === client ? failed.error : undefined;
  if (!client || (!read && !error)) return undefined;
  return { teams: read?.teams ?? [], devices: read?.devices ?? [], ...(error ? { error } : {}), change };
}
