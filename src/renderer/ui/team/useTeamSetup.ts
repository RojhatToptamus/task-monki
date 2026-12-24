import { useEffect, useState } from 'react';
import { takesOwnAccounts } from '../../../shared/host/hubLink';
import { teamGitHostOf, type TeamRepositories, type TeamView } from '../../../shared/teamAdmin';
import type { TeamConnectionOperations } from '../../api/connections';
import { teamSetup, type SetupRow } from '../../model/teamSetup';
import { hubRunnerConnections } from './hubRunnerConnections';
import { useTeamRepositories, type TeamRepositoryLists } from './useTeamRepositories';
import type { HubSession } from './useHubSession';

/**
 * A team's list as its owner or admin sees it: the repositories its installation covers that
 * they reach on GitHub, or why there are none. Setup's GitHub row and the team's GitHub card read it;
 * it is read again as the installation changes, and from GitHub again when the card asks.
 */
export function useManagedTeamRepositories(session: HubSession | undefined, team: TeamView | undefined): TeamRepositoryLists {
  const installation = team ? teamGitHostOf(team, 'GITHUB')?.connection : undefined;
  return useTeamRepositories(session?.client, team && team.role !== 'member' && installation ? [team.organizationId] : NO_TEAMS,
    `${installation?.accountLogin ?? ''}\n${installation?.linkedAt ?? ''}`);
}

/**
 * A team's setup for its owners and admins: the hub's view of the team, its runners as the
 * directory says, the team's keys on each online runner that keeps keys, and the team's list as
 * `useManagedTeamRepositories` reads it. Undefined where there is no setup to show.
 */
export function useTeamSetup(session: HubSession | undefined, team: TeamView | undefined, repositories: TeamRepositories | undefined): SetupRow[] | undefined {
  const shows = Boolean(team && team.role !== 'member' && !team.teamOfOne);
  const keys = useRunnerAdminReads(session, shows ? team : undefined,
    (runner) => runner.connections?.personalKeys === 'AVAILABLE', (ops) => ops.listTeamConnections());
  if (!team) return undefined;
  const runners = session?.teamRunners.filter((runner) => runner.organizationId === team.organizationId) ?? [];
  return teamSetup(team, runners, (hostId) => keys?.[hostId], repositories);
}

const NO_TEAMS: readonly string[] = [];

type TeamRunner = HubSession['teamRunners'][number];

/**
 * One admin call on each of a team's online runners that `reads`, for its owners and admins:
 * read as the team is read again (a runner came or went, a step was taken) or its online runners
 * change. A runner whose call failed is missing from the answer, so it reads as still unknown.
 * Answers read for an earlier view of the team stand until the new read answers.
 */
export function useRunnerAdminReads<T>(
  session: HubSession | undefined,
  team: TeamView | undefined,
  reads: (runner: TeamRunner) => boolean,
  read: (ops: TeamConnectionOperations) => Promise<T>
): Readonly<Record<string, T>> | undefined {
  const [answers, setAnswers] = useState<Readonly<Record<string, T>>>();
  const manages = team && team.role !== 'member';
  const runners = manages ? (session?.teamRunners ?? [])
    .filter((runner) => runner.organizationId === team.organizationId && runner.state === 'ONLINE' && takesOwnAccounts(runner.connections) && reads(runner)) : [];
  const readKey = runners.map((runner) => runner.hostId).join('\n');
  useEffect(() => {
    const access = session ? hubRunnerConnections(session) : undefined;
    if (!team || !access || !readKey) return undefined;
    let current = true;
    void Promise.all(runners.map(async (runner) => {
      const ops = access.team?.(runner)?.ops;
      return [runner.hostId, ops ? await read(ops).catch(() => undefined) : undefined] as const;
    })).then((read) => {
      if (current) setAnswers(Object.fromEntries(read.filter((entry): entry is readonly [string, Awaited<T>] => entry[1] !== undefined)));
    });
    return () => {
      current = false;
    };
  }, [team, readKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return readKey ? answers : undefined;
}
