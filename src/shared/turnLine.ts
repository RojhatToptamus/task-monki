import { whoWorks } from './agentWords';
import type { BotRef, BotStep, BotStepAct } from './bot';
import { pluralize } from './plural';

/** What a turn of a bot did, in one line. `now`: what it does at this moment, behind the rest. */
export interface TurnLine {
  past: string;
  now?: string;
}

type NameOf = (ref: BotRef) => string | undefined;

/** A verb as it happens, once it is over, and as it stands after "couldn't". */
type Verb = readonly [now: string, past: string, plain: string];
interface Kind {
  verb: Verb;
  /** One of the things, by its name; nothing where the verb says all. */
  one(step: BotStep, nameOf: NameOf): string;
  /** How several are counted. */
  many: string;
  /** The same where the part before it named its task: "Handed in Address form, read its change". */
  again?(step: BotStep): string;
  /** What it does counts more than what it only read or asked. */
  weight: 'CHANGES' | 'ASKS' | 'READS';
}

const NOUNS: Record<BotRef['kind'], string> = { TASK: 'task', PROJECT: 'project', PULL_REQUEST: 'pull request' };
const named = (step: BotStep, nameOf: NameOf) => {
  const [first] = step.about;
  return (first && (nameOf(first) ?? `a ${NOUNS[first.kind]}`)) ?? 'something';
};
const thing: Kind['one'] = (step, nameOf) => step.path?.slice(step.path.lastIndexOf('/') + 1) || `${step.about[0]?.kind === 'TASK' ? 'the change in ' : ''}${named(step, nameOf)}`;
const agentIn: Kind['one'] = (step, nameOf) => `${step.agent ? whoWorks(step.agent) : 'the agent'}${step.about.length ? ` in ${named(step, nameOf)}` : ''}`;
const only = (words: string): Kind['one'] => () => words;
const it = () => 'it';
const agentAlone = (step: BotStep) => (step.agent ? whoWorks(step.agent) : 'the agent');

const KINDS: Record<BotStepAct, Kind> = {
  STARTED: { verb: ['starting', 'started', 'start'], one: named, many: 'task', weight: 'CHANGES' },
  PLANNED: { verb: ['planning', 'planned', 'plan'], one: named, many: 'task', weight: 'CHANGES' },
  WROTE: { verb: ['writing to', 'wrote to', 'write to'], one: agentIn, many: 'agent', again: agentAlone, weight: 'CHANGES' },
  ANSWERED: { verb: ['answering', 'answered', 'answer'], one: agentIn, many: 'agent', again: agentAlone, weight: 'CHANGES' },
  GAVE: { verb: ['giving', 'gave', 'give'], one: (step, nameOf) => `${named(step, nameOf)} to ${step.agent ? whoWorks(step.agent) : 'another agent'}`, many: 'task', again: (step) => `it to ${step.agent ? whoWorks(step.agent) : 'another agent'}`, weight: 'CHANGES' },
  STOPPED: { verb: ['stopping', 'stopped', 'stop'], one: named, many: 'task', again: it, weight: 'CHANGES' },
  MADE_READY: { verb: ['handing in', 'handed in', 'hand in'], one: named, many: 'task', again: it, weight: 'CHANGES' },
  DECIDED: { verb: ['making', 'made', 'make'], one: only('a decision'), many: 'decision', weight: 'CHANGES' },
  PROMISED: { verb: ['setting', 'set', 'set'], one: only('a reminder'), many: 'reminder', weight: 'CHANGES' },
  ASKED_REVIEW: { verb: ['asking for a review of', 'asked for a review of', 'ask for a review of'], one: named, many: 'task', again: it, weight: 'ASKS' },
  ASKED_AGENTS: { verb: ['asking', 'asked', 'ask'], one: (step) => (step.agent ? whoWorks(step.agent) : 'an agent'), many: 'agent', weight: 'ASKS' },
  READ: { verb: ['reading', 'read', 'read'], one: thing, many: 'file', again: () => 'its change', weight: 'READS' },
  SEARCHED: { verb: ['searching', 'searched', 'search'], one: named, many: 'project', weight: 'READS' },
  LOOKED_AT_PAGE: { verb: ['looking at', 'looked at', 'look at'], one: (step, nameOf) => (step.path === '/' ? 'the start page' : step.path ?? named(step, nameOf)), many: 'page', weight: 'READS' },
  LOOKED_AT_PICTURE: { verb: ['looking at', 'looked at', 'look at'], one: only('your picture'), many: 'picture', weight: 'READS' }
};
const WEIGHTS = ['CHANGES', 'ASKS', 'READS'] as const;
/** So many kinds stand in the line of a turn that is over. */
const MOST = 4;

/**
 * The line under the person's words, from the results of the bot's calls alone. While it works its parts stand in the order in
 * which they began. Afterwards what changed something leads. One thing of a kind is named, two are, and more are counted.
 */
export function turnLine(steps: readonly BotStep[], nameOf: NameOf, works = false): TurnLine {
  const done = steps.filter(({ state }) => state === 'DONE');
  const groups = [...groupBy(done).values()];
  // What was counted once needs its noun no more: "started 3 tasks, planned 2".
  const inOrder = works ? groups : WEIGHTS.flatMap((weight) => groups.filter((group) => KINDS[group[0]!.act].weight === weight));
  const counted = new Set<string>();
  const parts = inOrder.map((group, index) => groupWords(group, nameOf, counted, taskOf(inOrder[index - 1])));
  const running = works ? steps.filter(({ state }) => state === 'RUNS').at(-1) : undefined;
  if (works) {
    const now = running && stepWords(running, nameOf, 0, taskOf(groups.at(-1)));
    return { past: capital(parts.join(', ')), ...(now ? { now: parts.length ? now : capital(now) } : {}) };
  }
  // Something that was not found says nothing beside what was done, but where nothing else happened the line says it.
  const failed = steps.find(({ act, state }) => state === 'FAILED' && (!parts.length || KINDS[act].weight === 'CHANGES'));
  const shown = parts.length > MOST ? [...parts.slice(0, MOST - 1), `and ${parts.length - MOST + 1} more`] : parts;
  return { past: capital([...shown, ...(failed ? [stepWords(failed, nameOf, 2)] : [])].join(', ')) };
}

/** What goes on in a turn, where it stands alone. */
export function doingWords(steps: readonly BotStep[], nameOf: NameOf): string {
  const running = steps.filter(({ state }) => state === 'RUNS').at(-1);
  return running ? capital(stepWords(running, nameOf, 0)) : 'Thinking';
}

/** One step in its own row, with what it was about. */
export function stepWords(step: BotStep, nameOf: NameOf, tense: 0 | 1 | 2 = step.state === 'RUNS' ? 0 : step.state === 'FAILED' ? 2 : 1, before?: string): string {
  const { verb, one, again } = KINDS[step.act];
  const did = `${tense === 2 ? 'couldn’t ' : ''}${verb[tense]}`;
  if (again && before && before === taskOf([step])) return phrase(did, again(step));
  const things = step.about.length > 1 && !step.path && (one === named || one === thing) ? list(step.about.map((ref) => nameOf(ref) ?? `a ${NOUNS[ref.kind]}`), NOUNS[step.about[0]!.kind]) : one(step, nameOf);
  return phrase(did, things);
}

/** Things of one act that are counted as the same kind: a file is none with a project, and a rule is none with a decision. */
function groupBy(steps: readonly BotStep[]): Map<string, BotStep[]> {
  const groups = new Map<string, BotStep[]>();
  for (const step of steps) {
    const key = `${step.act} ${step.path && step.act === 'READ' ? 'file' : step.about[0]?.kind ?? ''}`;
    groups.set(key, [...groups.get(key) ?? [], step]);
  }
  return groups;
}

/** The one task that these steps are about, or nothing where they are about several, or about its files and pages. */
function taskOf(steps: readonly BotStep[] = []): string | undefined {
  const ids = new Set(steps.map(({ about, path }) => (about.length === 1 && about[0]!.kind === 'TASK' && !path ? about[0]!.id : undefined)));
  return ids.size === 1 ? [...ids][0] : undefined;
}

/** "handed in Address form", and "handed it in". */
const phrase = (verb: string, things: string) => (things === 'it' && verb.endsWith(' in') ? `${verb.slice(0, -3)} it in` : `${verb} ${things}`);

/** `named`: the task whose title stands right before. */
function groupWords(steps: readonly BotStep[], nameOf: NameOf, before: Set<string>, named?: string): string {
  const { act } = steps[0]!;
  const { verb, one, many, again } = KINDS[act];
  if (again && named && named === taskOf(steps)) return phrase(verb[1], again(steps[0]!));
  const apart = steps.flatMap((step) => (step.about.length > 1 && !step.path ? step.about.map((ref) => ({ ...step, about: [ref] })) : [step]));
  const things = [...new Set(apart.map((step) => one(step, nameOf)))];
  const count = Math.max(things.length, ...steps.map(({ count: said }) => said ?? 0));
  const noun = act === 'READ' && !steps[0]!.path ? NOUNS[steps[0]!.about[0]?.kind ?? 'TASK'] : many;
  // Two rules have one name, so they are counted.
  const counted = count > things.length || (things.length === 1 && steps.length > 1 && ['DECIDED', 'PROMISED', 'LOOKED_AT_PICTURE'].includes(act)) ? Math.max(count, steps.length) : undefined;
  if (things.length > 1 && before.has(noun)) return `${verb[1]} ${counted ?? things.length}`;
  if (counted || things.length > 2) before.add(noun);
  return `${verb[1]} ${counted ? pluralize(counted, noun) : list(things, noun)}`;
}

function list(things: readonly string[], noun: string): string {
  return things.length > 2 ? pluralize(things.length, noun) : things.join(' and ');
}

function capital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
