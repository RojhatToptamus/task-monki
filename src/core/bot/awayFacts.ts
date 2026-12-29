import { BOT_ACTS, botHasProject, type AwayFacts, type Bot, type BotAct, type BotLead } from '../../shared/bot';
import type { Repository, Task, TaskSnapshot } from '../../shared/contracts';
import { selectRemoteRepositories } from '../../shared/remoteWork';
import { withoutSandbox } from './commandAnswers';

/** So many commits without a check say that a project has none. */
const COMMITS = 10;

/** The projects of a bot in which a task can work now. */
export function projectsOf(bot: Pick<Bot, 'repositoryIds'>, { repositories }: Pick<TaskSnapshot, 'repositories'>): Repository[] {
  return repositories.filter((repository) => repository.kind !== 'DESIGN_MANAGED' && !repository.noProject && repository.status !== 'DISCONNECTED' && botHasProject(bot, repository.id));
}

/** What the card says that asks what the bot may do while the person is away, from the stored records. `reviewers`: the agents that have a reviewer of their own, as they say themselves. */
export function awayFacts(bot: Bot, leads: readonly BotLead[], all: TaskSnapshot, reviewers: readonly string[]): AwayFacts {
  const projects = projectsOf(bot, all);
  const does: Record<BotAct, boolean> = {
    APPROVE: bot.access !== 'REVIEWED',
    PREVIEW: !bot.always.includes('PREVIEW') && projects.some(({ approvedPreviews }) => Boolean(approvedPreviews?.length)),
    PUSH: !bot.always.includes('PUSH') && projects.some(hasGitHost),
    MERGE: projects.some(hasGitHost)
  };
  const open = leads.filter(({ state }) => state === 'LEADS').flatMap(({ taskId }) => all.tasks.find((task) => task.id === taskId && task.kind === 'NORMAL') ?? []);
  const accessOf = ({ id, agentSettings }: Task) => ({ ...agentSettings, ...all.chats.find((chat) => chat.id === id)?.settings });
  const full = open.filter((task) => accessOf(task).approvalPolicy?.toLowerCase() === 'never');
  return {
    acts: BOT_ACTS.filter((act) => does[act]),
    onlyKnown: [...new Set(open.filter((task) => !full.includes(task) && !(reviewers.includes(task.runtimeId) && withoutSandbox(accessOf(task)))).map(({ runtimeId }) => runtimeId))],
    fullAccess: full.length,
    withoutChecks: projects.filter((project) => hasGitHost(project) && neverChecked(project, all)).map(({ id }) => id)
  };
}

export function hasGitHost({ remotes }: Pick<Repository, 'remotes'>): boolean {
  return selectRemoteRepositories(remotes).length > 0;
}

/** Whether the app read the checks of the project's last commits and found none. Where it read nothing yet, it does not know. */
function neverChecked({ id }: Repository, { ciRollups, tasks }: TaskSnapshot): boolean {
  const own = new Set(tasks.filter(({ repositoryId }) => repositoryId === id).map((task) => task.id));
  const commits = new Map<string, number>();
  for (const rollup of ciRollups.filter(({ taskId }) => own.has(taskId)).sort((left, right) => right.observedAt.localeCompare(left.observedAt))) {
    if (rollup.headSha) commits.set(rollup.headSha, Math.max(commits.get(rollup.headSha) ?? 0, rollup.totalCount));
  }
  const last = [...commits.values()].slice(0, COMMITS);
  return last.length > 0 && last.every((checks) => checks === 0);
}
