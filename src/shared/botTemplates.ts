import type { AgentChoice, Bot, BotGoal, BotPromise, BotRule, CharacterId } from './bot';
import { CHARACTERS } from './bot';
import { REVIEWS } from './botAgents';

/** How often a bot looks by itself. */
export type Rhythm = NonNullable<BotPromise['every']>;

/** A purpose that is written already, with what comes with it. Nobody gets a right with it. */
export interface BotTemplate {
  id: string;
  label: string;
  /** What it does, in a few words. */
  line: string;
  name: string;
  character: Exclude<CharacterId, 'main' | 'none'>;
  /** What the bot gets, word by word, unless the person changes it. */
  purpose: string;
  /** Where it works at first. HOSTED: the project used last that has a Git host, which its work comes from. */
  projects: 'ALL' | 'LAST' | 'HOSTED';
  starts: Bot['starts'];
  openAtMost: number;
  looks: { every: Rhythm; hour: number; words: string; watch?: NonNullable<BotPromise['watch']>['kind'] };
  goal?: Pick<BotGoal, 'title' | 'good' | 'measure' | 'target'>;
  /** Its own reviews are done with this effort. */
  reviewEffort?: string;
}

export const BOT_TEMPLATES: readonly BotTemplate[] = [
  {
    id: 'product', label: 'Product manager', line: 'Turns ideas into tasks that are ready to start', name: 'Product', character: 'product', projects: 'ALL', starts: 'READS', openAtMost: 0,
    looks: { every: 'WEEK', hour: 8, words: 'Say in five lines what is worth doing this week, and what I’d drop' },
    purpose: 'Turn what I bring you into tasks that are ready to start: ideas, complaints from customers, issues, half sentences. Read the project first, so you don’t ask for something that’s already there. Ask me what you can’t know, one thing at a time. A task is ready when it says what should be different, why, what done means and what stays out. Every Monday, tell me in five lines what is worth doing this week and what you’d drop. Disagree with me when the code or the numbers say something else. Never start work on code.'
  },
  {
    id: 'factory', label: 'Software factory', line: 'Finds small things to fix and ships them', name: 'Factory', character: 'factory', projects: 'LAST', starts: 'ANY', openAtMost: 3,
    looks: { every: 'WORKDAY', hour: 9, words: 'Look for the next small thing worth fixing' },
    goal: { title: 'You merge 8 of 10', good: 'You merge 8 of the last 10 pull requests.', measure: { kind: 'MERGED' }, target: { is: 'OVER', value: 8 } },
    purpose: 'Look for small things worth fixing in this project: a bug nobody reported, a slow spot, a test that fails now and then, a dependency that needs an update, a page that breaks on a phone. Fix one at a time, and bring me a pull request that I can merge in two minutes. Say what was wrong, how you know, and what you checked. Learn from what I merge and what I close, and bring me less of what I close. Stop while three are waiting for me. Never start anything that needs a decision from me, changes how the product works, or is larger than about 200 lines.'
  },
  {
    id: 'reviewer', label: 'Reviewer', line: 'Reads every pull request before you do', name: 'Review', character: 'reviewer', projects: 'HOSTED', starts: 'READS', openAtMost: 3,
    looks: { every: 'DAY', hour: 8, words: 'Read the new pull requests', watch: 'PULL_REQUESTS' }, reviewEffort: 'high',
    purpose: 'Read every new pull request in this project before I do, mine too. Say in the first line whether I can merge it. Then say what matters, in order: what breaks, what is missing, what will be hard to change later. Name the place. Leave out taste and everything that a formatter does. Try what you can try, and name what you didn’t check. If somebody pushes again, say only what changed for you. Never write on the Git host, and never approve or merge. I send what I want to send.'
  },
  {
    id: 'triage', label: 'Issue triage', line: 'Finds the real ones, drafts replies', name: 'Issues', character: 'triage', projects: 'HOSTED', starts: 'READS', openAtMost: 3,
    looks: { every: 'DAY', hour: 8, words: 'Read the new issues', watch: 'ISSUES' },
    purpose: 'Read new issues every morning and find out which ones are real. Try to repeat what they describe, look for the place in the code, and look for the same one from before. Tell me in one line each: real, already fixed, the same as another one, a question, or can’t tell and why. Draft a reply where one is due, short and friendly, in the language of the issue. If something loses data or breaks for many people, tell me at once and don’t wait for the morning. Never answer, label or close anything yourself.'
  }
];

export function botTemplate(id: string | undefined): BotTemplate | undefined {
  return BOT_TEMPLATES.find((template) => template.id === id);
}

/** What the person can change of a template before its bot begins, beside its text. */
export interface TemplateChoices {
  openAtMost?: number;
  every?: Rhythm;
}

export interface TemplateRecords {
  bot: Pick<Bot, 'starts' | 'openAtMost'>;
  promises: Array<Pick<BotPromise, 'words' | 'dueAt' | 'every' | 'watch'>>;
  goals: Array<Pick<BotGoal, 'title' | 'good' | 'measure' | 'target' | 'repositoryId'>>;
  rules: Array<Pick<BotRule, 'kind' | 'use'>>;
}

/** The records that come with a template. `standard`: the person's agent for new work, which does its reviews, unless they have a rule for those (`reviews`): then it is their choice, with more effort. */
export function templateRecords(template: BotTemplate, { openAtMost, every }: TemplateChoices, given: { repositoryIds: readonly string[]; standard: AgentChoice; reviews?: AgentChoice; now: Date }): TemplateRecords {
  const { looks, goal, reviewEffort } = template;
  const rhythm = every ?? looks.every;
  const dueAt = nextLook(rhythm, looks.hour, given.now).toISOString();
  const { model: _model, modelProvider: _provider, effort: _effort, serviceTier: _tier, ...agent } = given.standard;
  return {
    bot: { starts: template.starts, openAtMost: openAtMost ?? template.openAtMost },
    promises: looks.watch
      ? given.repositoryIds.map((repositoryId) => ({ words: looks.words, dueAt, every: rhythm, watch: { repositoryId, kind: looks.watch!, since: given.now.toISOString() } }))
      : [{ words: looks.words, dueAt, every: rhythm }],
    goals: goal ? given.repositoryIds.slice(0, 1).map((repositoryId) => ({ ...goal, repositoryId })) : [],
    rules: reviewEffort ? [{ kind: REVIEWS, use: { ...given.reviews ?? agent, effort: reviewEffort } }] : []
  };
}

/** The next time of a rhythm. A week begins on Monday. */
export function nextLook(every: Rhythm, hour: number, now: Date): Date {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  const fits = () => next > now && (every === 'DAY' || (every === 'WEEK' ? next.getDay() === 1 : next.getDay() % 6 !== 0));
  while (!fits()) next.setDate(next.getDate() + 1);
  return next;
}

const NAMES: ReadonlyArray<[RegExp, string]> = [
  [/\bissues?\b/iu, 'Issues'], [/\b(?:pull requests?|reviews?)\b/iu, 'Review'], [/\btests?\b/iu, 'Tests'], [/\b(?:docs?|documentation|guide|readme)\b/iu, 'Docs'], [/\breleases?\b/iu, 'Release'],
  [/\b(?:dependenc(?:y|ies)|packages?|updates?)\b/iu, 'Updates'], [/\b(?:security|vulnerabilit)/iu, 'Security'], [/\b(?:ideas?|tasks?|roadmap)\b/iu, 'Product'], [/\b(?:design|interface|pages?)\b/iu, 'Design']
];

/** A name for a bot whose purpose the person wrote: what it is about. */
export function nameFrom(purpose: string, taken: readonly string[]): string {
  const about = NAMES.map(([words, name]) => ({ name, at: purpose.search(words) })).filter(({ at }) => at >= 0).sort((left, right) => left.at - right.at)[0]?.name ?? 'Helper';
  return freeName(about, taken);
}

/** A name that no other bot has. */
export function freeName(name: string, taken: readonly string[]): string {
  const known = new Set(taken.map((other) => other.toLowerCase()));
  for (let count = 1; ; count += 1) {
    const next = count === 1 ? name : `${name} ${count}`;
    if (!known.has(next.toLowerCase())) return next;
  }
}

/** The first look that no bot has. The main one's is its own. */
export function freeCharacter(taken: readonly CharacterId[]): CharacterId {
  const own = CHARACTERS.filter((character) => character !== 'main' && character !== 'none');
  return own.find((character) => !taken.includes(character)) ?? own[0]!;
}
