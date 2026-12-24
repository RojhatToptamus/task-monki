import type { ConnectionSummary } from '../../shared/connections';
import { takesOwnAccounts, type RunnerConnectionFacts } from '../../shared/host/hubLink';
import { teamGitHostOf, type TeamGitHost, type TeamRepositories, type TeamView } from '../../shared/teamAdmin';
import { runnerStateWords } from './team';
import { repositoryCount } from './teamRepositories';

/** What a team the operator set up needs before its first task, in the order its owner does it. */
export type SetupStep = 'github' | 'runner' | 'ai' | 'people';

export interface SetupRow {
  step: SetupStep;
  label: string;
  /** What is true now, in a few words. */
  fact: string;
  /** Nothing is left to do on it. */
  done: boolean;
  /** It waits on another row, and offers no step of its own. */
  waits?: boolean;
}

/** A team's runner as the hub's directory carries it: what its facts say of the connections it keeps. */
export interface SetupRunner {
  hostId: string;
  connections?: RunnerConnectionFacts;
}

const LABELS: Record<SetupStep, string> = { github: 'GitHub', runner: 'Runner', ai: 'AI access', people: 'People' };

/**
 * A team's setup as its owners and admins read it, each row's state read from the hub and the
 * team's runners, never ticked by hand. Undefined where there is none to show: for a member, and for
 * a person's own team of one. `teamKeys` is the team's keys on a runner as its admin call lists them;
 * undefined while they are read. `repositories` is the team's list as the reader sees it;
 * undefined while it is read.
 */
export function teamSetup(
  team: TeamView,
  runners: readonly SetupRunner[],
  teamKeys: (hostId: string) => readonly ConnectionSummary[] | undefined,
  repositories: TeamRepositories | undefined
): SetupRow[] | undefined {
  if (team.role === 'member' || team.teamOfOne) return undefined;
  const row = (step: SetupStep, fact: string, done: boolean, waits = false): SetupRow => ({ step, label: LABELS[step], fact, done, ...(waits ? { waits } : {}) });
  const rows: SetupRow[] = [];
  const github = teamGitHostOf(team, 'GITHUB');
  // A hub without a GitHub App has no installation to connect.
  if (github) rows.push(gitHubRow(github, repositories, row));
  const online = team.runners.filter((runner) => runner.state === 'ONLINE');
  rows.push(team.runners.length === 0 ? row('runner', 'No runner', false)
    // With none online, the one heard from last: a registration left unused never stands for the team.
    : online.length === 0 ? row('runner', runnerStateWords(latest(team.runners)), false)
      : row('runner', runnerStateWords(online[0]!), true));
  rows.push(aiAccess(online.flatMap((entry) => runners.filter((runner) => runner.hostId === entry.hostId)), teamKeys, row));
  const others = team.members.length - 1 + team.invitations.length;
  rows.push(others > 0 ? row('people', `${team.members.length + team.invitations.length} people`, true) : row('people', 'Only you', false));
  return rows;
}

/**
 * Whether the setup has a step left, where there is a setup at all. A row still being read is no
 * step: a team that is set up shows no setup while its runner answers.
 */
export function setupOpen(rows: readonly SetupRow[] | undefined): boolean {
  return Boolean(rows?.some((row) => !row.done && !row.waits));
}

/**
 * The team's GitHub: not connected, or uninstalled there; an installation that covers no
 * repository yet; else its account, with how many of its repositories the reader sees. A list GitHub
 * could not give the reader (their own link, their reach, GitHub not answering) is theirs to resolve,
 * not the team's setup, so the row is done with the account alone.
 */
function gitHubRow(
  github: TeamGitHost,
  repositories: TeamRepositories | undefined,
  row: (step: SetupStep, fact: string, done: boolean, waits?: boolean) => SetupRow
): SetupRow {
  const { connection: installation } = github;
  if (!installation || repositories?.empty === 'NOT_CONNECTED') return row('github', github.lost ? 'Uninstalled on GitHub' : 'Not connected', false);
  if (repositories?.empty === 'NOT_INSTALLED') return row('github', 'Uninstalled on GitHub', false);
  if (!repositories) return row('github', 'Checking…', false, true);
  if (repositories.empty === 'NOTHING_CHOSEN') return row('github', 'No repositories chosen', false);
  const count = repositories.repositories.length;
  return row('github', count ? `${repositoryCount(count)} on ${installation.accountLogin}` : `On ${installation.accountLogin}`, true);
}

/**
 * What pays for turns on the team's online runners: the team's key, else members' own
 * accounts while the switch lets them; where neither, the row is open. A runner that takes
 * no accounts of its people takes no team key either: it runs on its own login.
 */
function aiAccess(
  runners: readonly SetupRunner[],
  teamKeys: (hostId: string) => readonly ConnectionSummary[] | undefined,
  row: (step: SetupStep, fact: string, done: boolean, waits?: boolean) => SetupRow
): SetupRow {
  if (runners.length === 0) return row('ai', 'Waits for a runner', false, true);
  const facts: string[] = [];
  for (const runner of runners) {
    const takes = takesOwnAccounts(runner.connections);
    const keys = takes && runner.connections!.personalKeys === 'AVAILABLE' ? teamKeys(runner.hostId) : [];
    if (keys === undefined) return row('ai', 'Checking…', false, true);
    const key = keys.find((connection) => connection.state !== 'disconnected');
    if (key?.state === 'connecting') return row('ai', 'Checking…', false, true);
    if (key && key.state !== 'connected') return row('ai', 'Team key refused', false);
    const fact = !takes ? 'The runner\'s own account' : key ? 'Team key' : runner.connections!.membersOwnAccounts !== false ? 'Members\' own accounts' : undefined;
    if (!fact) return row('ai', 'No team key', false);
    facts.push(fact);
  }
  return row('ai', [...new Set(facts)].join(', '), true);
}

/** The runner heard from last. */
function latest<T extends { lastSeenAt: string | null }>(runners: readonly T[]): T {
  return [...runners].sort((a, b) => (Date.parse(b.lastSeenAt ?? '') || 0) - (Date.parse(a.lastSeenAt ?? '') || 0))[0]!;
}
