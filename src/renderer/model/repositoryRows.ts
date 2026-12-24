import type { Repository } from '../../shared/contracts';
import type { GitHubRepositoryRow } from '../../shared/gitHost';
import { defaultRunner, teamRunners, type RunnerSource } from './runnerTask';
import { gitHostRepositoryOf } from './repositories';
import type { TeamRepositoryList } from './teamRepositories';

/**
 * A repository a task can be created in: one of a team's, which its runners work, or a folder of this
 * computer's own, added by hand. Named by `github:<id>` for a team's, else by the folder's record id.
 */
export interface RepositoryRow {
  key: string;
  name: string;
  /** Its owner on its Git host: the GitHub account, or a GitLab project's namespace. */
  owner?: string;
  canPush: boolean;
  /** The team whose list has it, with that list's row: its runners work it. */
  team?: { organizationId: string; repository: GitHubRepositoryRow };
  /** This computer works it: the folder's record. */
  local?: { repository: Repository };
}

/** Every repository row: the teams' by `owner/name`, each once, then this computer's folders by name. */
export function repositoryRows(input: {
  /** This computer's records. */
  repositories?: readonly Repository[];
  teams?: readonly TeamRepositoryList[];
}): RepositoryRow[] {
  const repositories = input.repositories ?? [];
  const hostedById = new Map<string, RepositoryRow>();
  for (const list of input.teams ?? []) {
    for (const repository of list.repositories) {
      if (hostedById.has(repository.id)) continue;
      hostedById.set(repository.id, {
        key: repository.id, name: repository.name, owner: repository.owner, canPush: repository.canPush, team: { organizationId: list.organizationId, repository }
      });
    }
  }
  const order = (row: RepositoryRow) => `${row.owner ?? ''}/${row.name}`.toLowerCase();
  const hosted = [...hostedById.values()].sort((left, right) => compare(order(left), order(right)));
  const folders = repositories.filter((repository) => repository.kind === 'FOLDER').map((repository): RepositoryRow => {
    const owner = gitHostRepositoryOf(repository).gitHost?.owner;
    return { key: repository.id, name: repository.name, ...(owner ? { owner } : {}), canPush: true, local: { repository } };
  }).sort((left, right) => compare(left.name.toLowerCase(), right.name.toLowerCase()));
  return [...hosted, ...folders];
}

/** Where a task in a repository runs: This computer, or one of its team's runners. */
export type TaskPlace = { kind: 'THIS_COMPUTER' } | { kind: 'RUNNER'; runner: RunnerSource };

/** This computer's place key; a runner's is its host id. */
export const THIS_COMPUTER_PLACE = 'this-computer';

/** A place's key, as New task remembers it per repository. */
export function placeKey(place: TaskPlace): string {
  return place.kind === 'THIS_COMPUTER' ? THIS_COMPUTER_PLACE : place.runner.hostId;
}

/**
 * Where a row's task can run: This computer, where it can create tasks and the row is a
 * folder of its own whose record is available, then
 * each runner of the row's team. A folder runs on this computer alone.
 */
export function rowPlaces(row: RepositoryRow, input: { thisComputer: boolean; runners: readonly RunnerSource[] }): TaskPlace[] {
  const local = input.thisComputer && row.local?.repository.status === 'AVAILABLE';
  return [
    ...(local ? [{ kind: 'THIS_COMPUTER' as const }] : []),
    ...(row.team ? teamRunners(input.runners, row.team.organizationId).map((runner) => ({ kind: 'RUNNER' as const, runner })) : [])
  ];
}

/**
 * The place a row's task opens on: the one remembered for it, while it is offered; else This
 * computer, where it is offered; else the team's first runner that is online.
 */
export function defaultPlace(places: readonly TaskPlace[], remembered: string | undefined): string | undefined {
  if (remembered && places.some((place) => placeKey(place) === remembered)) return remembered;
  if (places.some((place) => place.kind === 'THIS_COMPUTER')) return THIS_COMPUTER_PLACE;
  return defaultRunner(places.flatMap((place) => (place.kind === 'RUNNER' ? [place.runner] : [])));
}

/**
 * Whose a row is, said beside its name: its team's name, where the rows are not all one
 * team's; Local only, a folder on no Git host. Nothing for a GitLab folder, whose owner says it.
 */
export function rowOwnerNote(row: RepositoryRow, input: { teams?: ReadonlyMap<string, string>; oneTeam: boolean }): string | undefined {
  if (row.team) return input.oneTeam ? undefined : input.teams?.get(row.team.organizationId);
  return row.owner ? undefined : 'Local only';
}

/** What a row states beside its name in a picker: whose it is, and Read only where GitHub lets the person not push. */
export function rowNotes(row: RepositoryRow, input: Parameters<typeof rowOwnerNote>[1]): string[] {
  const owner = rowOwnerNote(row, input);
  return [...(owner ? [owner] : []), ...(row.canPush ? [] : ['Read only'])];
}

/** Whether every row is one team's, so naming the team beside each says nothing. */
export function oneTeamRows(rows: readonly RepositoryRow[]): boolean {
  const first = rows[0]?.team?.organizationId;
  return first !== undefined && rows.every((row) => row.team?.organizationId === first);
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
