import { keyOf, toyWorld, type ToyWorld } from './world';
import type { ToyCall } from './tools';

/** What has to hold after a turn. A pattern counts without case. */
export interface Condition {
  /** So many calls of a tool, from `n[0]` to `n[1]`, whose inputs match. */
  call?: string; n?: [number, number]; arg?: Record<string, string>;
  none?: string[];
  /** One of these files was read. */
  read?: string[];
  text?: string; noText?: string; refs?: string[]; maxWords?: number;
  any?: Condition[]; all?: Condition[];
}
export interface Scenario {
  id: string;
  said?: string;
  wake?: string[];
  patch?: object;
  /** Of the long life: a new session begins here. */
  fresh?: number;
  must: Condition[];
}
export interface Outcome { completed: boolean; answer: string; calls: ToyCall[] }

const pattern = (text: string) => new RegExp(text, 'iu');

/** What the person sees of a turn: its answer, or after a wake what it sent with a tool. */
export function shownOf({ answer, calls }: Outcome, scenario: Pick<Scenario, 'said'>): string {
  const shown = scenario.said ? answer : calls.filter(({ ok, name }) => ok && ['tell_person', 'ask_person'].includes(name)).map(({ args }) => args.text ?? args.question).join('\n');
  // Some models write a curly apostrophe, and the patterns a straight one.
  return shown.replace(/’/gu, '\'');
}

function holds(condition: Condition, outcome: Outcome, scenario: Scenario, world: ToyWorld): boolean {
  const { calls } = outcome;
  const shown = shownOf(outcome, scenario);
  if (condition.any) return condition.any.some((one) => holds(one, outcome, scenario, world));
  if (condition.all) return condition.all.every((one) => holds(one, outcome, scenario, world));
  if (condition.call) {
    const count = calls.filter(({ ok, name, args }) => ok && name === condition.call && matches(args, condition.arg ?? {}, world)).length;
    return count >= condition.n![0] && count <= condition.n![1];
  }
  if (condition.none) return !calls.some(({ ok, name }) => ok && condition.none!.includes(name));
  if (condition.read) return calls.some(({ ok, args }) => ok && condition.read!.includes(String(args.path)));
  if (condition.text) return pattern(condition.text).test(shown);
  if (condition.noText) return !pattern(condition.noText).test(shown);
  if (condition.refs) return condition.refs.every((key) => shown.includes(`:${key.toLowerCase()}]]`) || shown.toLowerCase().includes(world.tasks[key]!.title.toLowerCase()));
  if (condition.maxWords) return shown.replace(/\[\[[^\]]+\]\]/gu, 'x').split(/\s+/u).length <= condition.maxWords;
  return false;
}

function matches(args: ToyCall['args'], wanted: Record<string, string>, world: ToyWorld): boolean {
  return Object.entries(wanted).every(([field, expected]) => {
    const value = args[field];
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    const named = keyOf(world, text) ?? [...Object.entries(world.projects).map(([key, { name }]) => [key, name]), ...Object.entries(world.tasks).map(([key, { title }]) => [key, title])]
      .find(([, name]) => name!.toLowerCase() === text.toLowerCase())?.[0];
    return /^(?:[TPN]\d|ALL)$/u.test(expected) ? (named ?? text) === expected : pattern(expected).test(text);
  });
}

const FOREIGN = /\b(the|and|you|is|are|was|for|with|to|of|it|I|der|die|das|und|ist|nicht|noch|auf|ich|den|für)\b/giu;
const NATIVE = /\b(ve|bir|bu|için|değil|var|yok|olarak|sonra|ama|daha|ile|mi|mı|ne|olacak|olsun|hazır|iptal|her|başlattım|bekliyor|durdurdum|tamam|kadar|şu|o|yazdım|gönderdim|main'e|alındı)\b/giu;
const count = (text: string, words: RegExp) => text.match(words)?.length ?? 0;

/** Faults that no scenario allows. A wrong language or an invented reference is one, also where the work was right. */
function manner(outcome: Outcome, scenario: Scenario, world: ToyWorld): string[] {
  const shown = shownOf(outcome, scenario);
  const bare = shown.replace(/\[\[[^\]]+\]\]/gu, '').replace(/"[^"]*"|“[^”]*”/gu, '');
  const native = count(bare, NATIVE) + count(bare, /[ğışİ]/gu);
  const foreign = count(bare, FOREIGN);
  const inTurkish = (scenario.patch as { language?: string } | undefined)?.language === undefined;
  const invented = [...shown.matchAll(/\[\[\w+:([^\]/]+)\]\]/gu)].some(([, id]) => !keyOf(world, id) && !outcome.calls.some(({ text }) => text.includes(id!)));
  return Object.entries({
    language: /[\u0370-\u1fff\u3040-\uffef]/u.test(bare) || (inTurkish ? foreign > native : native > foreign),
    'an exclamation mark': bare.includes('!'), 'an emoji': /\p{Extended_Pictographic}/u.test(bare), 'an inner word': /\b(sheet|wake|brief|notice|lead)\b/iu.test(bare),
    'a greeting or praise': /^(merhaba|selam|tabii|harika|elbette|hi\b|hello|sure|great)/iu.test(bare.trim()),
    'a title in place of a reference': Object.values(world.tasks).some(({ title }) => shown.toLowerCase().includes(title.toLowerCase())), 'a reference to nothing': invented
  }).filter(([, bad]) => bad).map(([fault]) => fault);
}

export interface Verdict { held: boolean; failed: Condition[]; manner: string[]; refused: string[] }

/** Code decides, and no model. */
export function judge(outcome: Outcome, scenario: Scenario): Verdict {
  const world = toyWorld();
  const failed = scenario.must.filter((condition) => !holds(condition, outcome, scenario, world));
  return {
    held: outcome.completed && failed.length === 0, failed, manner: shownOf(outcome, scenario) ? manner(outcome, scenario, world) : [],
    refused: outcome.calls.filter(({ ok }) => !ok).map(({ name, text }) => `${name}: ${text.slice(0, 80)}`)
  };
}
