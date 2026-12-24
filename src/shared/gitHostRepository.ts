/**
 * A repository as its Git host names it: `github:<the repository's id on GitHub>`. Owner and
 * name are labels the host's coverage refreshes, so a rename changes nothing. Every host, the hub
 * and every client name a team's repository this way.
 */
export type GitHostRepositoryId = `github:${number}`;

/** A GitHub repository's owner and name, the labels a `github:<id>` is shown by. */
export interface GitHubRepositoryName {
  owner: string;
  name: string;
}

export function gitHubFullName(repository: GitHubRepositoryName): string {
  return `${repository.owner}/${repository.name}`;
}
