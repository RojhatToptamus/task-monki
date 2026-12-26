import { useCallback, useEffect, useState } from 'react';
import { kept, useKept } from '../kept';
import type { HubClient } from '../../api/hubClient';
import type { TeamRepositoryList } from '../../model/teamRepositories';

export interface TeamRepositoryLists {
  /** Each team's list, in the order asked, once all of them answered; kept while they are read again. */
  lists?: readonly TeamRepositoryList[];
  /** Why they could not be read. */
  error?: string;
  /** Reads them again; `fresh` names the teams to read from GitHub again, after their repositories were chosen there. */
  reload(fresh?: readonly string[]): void;
}

interface Read {
  key: string;
  lists?: readonly TeamRepositoryList[];
  error?: string;
}

const NO_CLIENT = {};

/** The teams whose repositories the person may create a task in. */
export function creatableTeams(memberships: ReadonlyArray<{ organizationId: string; canDrive: boolean; repositoryRead: boolean }> = []): string[] {
  return memberships.filter((membership) => membership.canDrive && membership.repositoryRead).map((membership) => membership.organizationId);
}

/**
 * The repositories of the given teams as the person sees them: as they were last read, then read again
 * from the hub when the surface opens, when `revision` changes (the team connected or changed its installation) and when
 * the surface asks again. Nothing polls.
 */
export function useTeamRepositories(client: HubClient | undefined, organizationIds: readonly string[], revision = ''): TeamRepositoryLists {
  const key = organizationIds.join('\n');
  const slot = `repositories ${key}\n${revision}`;
  const [read, take] = useKept<Read>(client ?? NO_CLIENT, slot);
  const [asked, setAsked] = useState<{ count: number; fresh: readonly string[] }>({ count: 0, fresh: [] });
  useEffect(() => {
    if (!client || !key) return undefined;
    let current = true;
    const readKey = `${key}\n${revision}`;
    void Promise.all(key.split('\n').map(async (organizationId): Promise<TeamRepositoryList> => ({
      organizationId,
      ...(await (asked.fresh.includes(organizationId) ? client.refreshTeamRepositories(organizationId) : client.teamRepositories(organizationId)))
    }))).then(
      (lists) => { if (current) take({ key: readKey, lists }); },
      (caught: unknown) => {
        if (!current) return;
        const error = caught instanceof Error ? caught.message : 'The team\'s repositories could not be read.';
        // What was read before for the same teams stays shown beside why it was not read again.
        const previous = kept<Read>(client, slot);
        take({ key: readKey, ...(previous?.key === readKey && previous.lists ? { lists: previous.lists } : {}), error });
      }
    );
    return () => { current = false; };
  }, [client, key, slot, revision, asked, take]);
  const reload = useCallback((fresh: readonly string[] = []) => setAsked((previous) => ({ count: previous.count + 1, fresh })), []);
  const shown = client && key && read?.key === `${key}\n${revision}` ? read : undefined;
  return {
    // No team to read lists nothing, once there is a client to say so.
    ...(shown?.lists ? { lists: shown.lists } : client && !key ? { lists: [] } : {}),
    ...(shown?.error ? { error: shown.error } : {}),
    reload
  };
}
