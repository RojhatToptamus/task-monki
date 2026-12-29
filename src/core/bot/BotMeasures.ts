import type { BotGoal, Measure } from '../../shared/bot';
import type { Repository, TaskSnapshot } from '../../shared/contracts';
import type { BotHost } from './BotHost';
import type { BotLooks } from './BotLooks';

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** Commits of a week that are asked about. A busier branch is judged by its newest ones. */
const MOST_COMMITS = 60;
const MERGED_OF = 10;

export interface Reading {
  value: number;
  spread?: number;
}

/** A number of a goal with its unit, as a person says it. */
export function inUnit({ kind }: Measure, value: number): string {
  return `${value} ${{ PAGE: 's', COUNT: value === 1 ? 'place' : 'places', MAIN: '%', ISSUES: value === 1 ? 'issue' : 'issues', MERGED: `of ${MERGED_OF}` }[kind]}`;
}

/** Takes the numbers of goals, by code alone. What cannot be read gives none: an old number is better than a guess. */
export class BotMeasures {
  /** How the checks of a commit ended. That does not change any more. */
  private readonly ended = new Map<string, 'PASSED' | 'FAILED'>();

  constructor(private readonly host: Pick<BotHost, 'work' | 'stores' | 'now'>, private readonly looks: Pick<BotLooks, 'openingTime'>) {}

  read(goal: BotGoal & { measure: Measure }, repository: Repository, tip: string, all: TaskSnapshot): Promise<Reading | undefined> {
    const { measure } = goal;
    switch (measure.kind) {
      case 'PAGE': return this.page(goal.botId, repository.id, measure.path, tip);
      case 'COUNT': return this.count(repository.path, tip, measure);
      case 'MAIN': return this.green(repository, tip);
      case 'ISSUES': return this.host.work.countIssues(repository.id, measure.label).then((value) => (value === undefined ? undefined : { value }));
      case 'MERGED': return this.merged(goal.botId, all);
    }
  }

  private async page(botId: string, repositoryId: string, path: string, commit: string): Promise<Reading> {
    const { seconds, spread } = await this.looks.openingTime(botId, repositoryId, path, { commit });
    const rounded = (value: number) => Math.round(value * 100) / 100;
    return { value: rounded(seconds), spread: rounded(spread) };
  }

  private async count(folder: string, tip: string, { words, in: place }: Extract<Measure, { kind: 'COUNT' }>): Promise<Reading> {
    // The words stand behind their own flag, so Git takes none of them for an option. It ends with 1 where it finds nothing.
    const out = await this.host.work.readGit(folder, ['grep', '-c', '-I', '-F', '-e', words, tip, '--', ...(place ? [`:(literal)${place}`] : [])])
      .catch((error: { code?: unknown }) => { if (error.code === 1) return ''; throw error; });
    return { value: out.split('\n').filter(Boolean).reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(':') + 1)), 0) };
  }

  /** For how much of the last seven days the newest commit had no failed check. Time whose checks nobody knows does not count. */
  private async green({ id, path }: Repository, tip: string): Promise<Reading | undefined> {
    const now = this.host.now().getTime();
    const from = now - WEEK_MS;
    const commits = (await this.host.work.readGit(path, ['log', '--first-parent', `--max-count=${MOST_COMMITS}`, '--format=%H %ct', tip])).split('\n').filter(Boolean)
      .map((line) => ({ commit: line.split(' ')[0]!, at: Number(line.split(' ')[1]) * 1_000 }));
    let [good, known, until] = [0, 0, now];
    for (const { commit, at } of commits) {
      const state = this.ended.get(commit) ?? await this.host.work.branchChecks(id, commit).then((checks) => checks?.state);
      if (state === 'PASSED' || state === 'FAILED') {
        this.ended.set(commit, state);
        const time = Math.max(0, until - Math.max(at, from));
        known += time;
        if (state === 'PASSED') good += time;
      }
      until = Math.min(until, at);
      if (at <= from) break;
    }
    return known ? { value: Math.round((good / known) * 100) } : undefined;
  }

  /** Of the bot's last pull requests that somebody ended, how many went in. */
  private async merged(botId: string, all: TaskSnapshot): Promise<Reading | undefined> {
    const led = new Set((await this.host.stores.bots.list('leads', { bot_id: botId })).map(({ taskId }) => taskId));
    const last = new Map<string, { at: string; merged: boolean }>();
    for (const { taskId, status, observedAt } of all.pullRequests) {
      if (led.has(taskId) && (status === 'MERGED' || status === 'CLOSED_UNMERGED') && observedAt >= (last.get(taskId)?.at ?? '')) last.set(taskId, { at: observedAt, merged: status === 'MERGED' });
    }
    const newest = [...last.values()].sort((left, right) => right.at.localeCompare(left.at)).slice(0, MERGED_OF);
    return newest.length === MERGED_OF ? { value: newest.filter(({ merged }) => merged).length } : undefined;
  }
}
