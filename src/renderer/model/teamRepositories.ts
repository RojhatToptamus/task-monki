import type { RepositoriesEmpty, TeamRepositories, TeamRepository } from '../../shared/teamAdmin';

/** One team's repositories as the person sees them, with the team they are its. */
export interface TeamRepositoryList extends TeamRepositories {
  organizationId: string;
}

/** One of a team's repositories, with its team: a row of New task's list. */
export interface TeamRepositoryRow {
  organizationId: string;
  repository: TeamRepository;
}

/** Every team's repositories, team by team in the order the lists come. */
export function teamRepositoryRows(lists: readonly TeamRepositoryList[]): TeamRepositoryRow[] {
  return lists.flatMap((list) => list.repositories.map((repository) => ({ organizationId: list.organizationId, repository })));
}

/** How many repositories, in words: "No repositories", "1 repository", "3 repositories". */
export function repositoryCount(count: number): string {
  return count === 0 ? 'No repositories' : count === 1 ? '1 repository' : `${count} repositories`;
}

/** The one step that resolves an empty repository list: Settings › Account, the team's section, or reading again. */
export type EmptyStep = { kind: 'ACCOUNT' } | { kind: 'TEAM'; organizationId: string } | { kind: 'RETRY' };

/** The order a cause is named in when the person's teams give several: what they can act on first. */
const EMPTY_ORDER: readonly RepositoriesEmpty[] = [
  'NOT_LINKED', 'NOT_CONNECTED', 'NOT_INSTALLED', 'NOTHING_CHOSEN', 'NO_ACCESS', 'HOST_UNAVAILABLE'
];

/**
 * Why the person's teams list no repository, as one fact and its one step, or none:
 * linking GitHub is the person's own (Account); connecting, installing or choosing the team's
 * repositories is an owner's or admin's, in the team's section; GitHub that did not answer is read again.
 */
export function emptyRepositoriesNote(lists: readonly TeamRepositoryList[], manages: (organizationId: string) => boolean): { words: string; step?: EmptyStep } {
  const list = lists.filter((candidate) => candidate.empty)
    .sort((a, b) => EMPTY_ORDER.indexOf(a.empty!) - EMPTY_ORDER.indexOf(b.empty!))[0];
  const team = (words: string) => (list && manages(list.organizationId) ? { words, step: { kind: 'TEAM' as const, organizationId: list.organizationId } } : { words });
  switch (list?.empty) {
    case 'NOT_LINKED': return { words: 'GitHub not linked', step: { kind: 'ACCOUNT' } };
    // The team's App, never the person's own link, which says "GitHub not linked".
    case 'NOT_CONNECTED': return team('GitHub App not connected');
    case 'NOT_INSTALLED': return team('Task Monki is not installed on your team\'s GitHub');
    case 'NOTHING_CHOSEN': return team('No repositories chosen');
    case 'NO_ACCESS': return { words: 'Your GitHub account cannot reach your team\'s repositories' };
    case 'HOST_UNAVAILABLE': return { words: 'GitHub did not answer', step: { kind: 'RETRY' } };
    default: return { words: 'No repositories' };
  }
}
