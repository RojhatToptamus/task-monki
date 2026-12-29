import type { BotRef, ShortKind, ShortRef } from './bot';

/** `t4` for the fourth task that the bot heard of. */
export function shortName(ref: Pick<ShortRef, 'kind' | 'number'>): string {
  return `${ref.kind}${ref.number}`;
}

/** The kinds that a text can name, by the word that stands before their short id in a reference. */
const WRITTEN_KINDS = { task: 't', project: 'p', pull: 'p' } as const satisfies Record<string, ShortKind>;
type WrittenKind = keyof typeof WRITTEN_KINDS;

function refOf(short: string, refs: readonly ShortRef[]): ShortRef | undefined {
  const [, kind, number] = /^([a-z])([1-9]\d{0,8})$/u.exec(short) ?? [];
  return refs.find((ref) => ref.kind === kind && ref.number === Number(number));
}

/** What a tool can be asked about, by its present name. */
export interface NamedTarget {
  kind: ShortKind;
  id: string;
  name: string;
}

/**
 * What a model means by an input: a short id, a reference, or the exact name of one thing. Where that is nothing, or
 * several have the name, it gets the names that exist.
 */
export function findTarget(input: string, refs: readonly ShortRef[], names: readonly NamedTarget[]): { kind: ShortKind; id: string } | { names: string[] } {
  const given = /^\[\[(?:task|project):([^\]]+)\]\]$/u.exec(input.trim())?.[1] ?? input.trim();
  const short = refOf(given, refs);
  if (short) return { kind: short.kind, id: short.targetId };
  const compared = (name: string) => name.normalize('NFC').toLowerCase();
  const [found, ...others] = names.filter(({ name }) => compared(name) === compared(given));
  return found && others.length === 0 ? { kind: found.kind, id: found.id } : { names: names.map(({ name }) => name) };
}

/** A thing that an answer names. `gone`: it was deleted, and this is the last title that it had. */
export interface NamedThing {
  title: string;
  gone?: true;
}

export interface AnswerFacts {
  refs: readonly ShortRef[];
  /** Nothing for what lies outside of the bot's projects. */
  find(ref: BotRef): NamedThing | undefined;
  /** The open tasks that the bot leads. */
  openTasks: ReadonlyArray<{ id: string; title: string }>;
}

/**
 * The names that words can mean which were finished at this time. A number that the model invented is still nothing once the
 * app gives the same one to something new. `saidAt` is absent while the words still come.
 */
export function factsAt<Facts extends Pick<AnswerFacts, 'refs'>>(facts: Facts, saidAt: string | undefined): Facts {
  return saidAt === undefined ? facts : { ...facts, refs: facts.refs.filter(({ givenAt }) => givenAt <= saidAt) };
}

/** An answer as Markdown. The target of a link is `#ref-` and its place in `links`. */
export interface NamedAnswer {
  text: string;
  links: BotRef[];
  /** References to nothing, as they were written. */
  unknown: string[];
}

const REFERENCE = /\[\[([^[\]\n]{1,120})\]\]/gu;
/** After so many characters without an end it is text and no reference. */
const HALF_REFERENCE = /\[(?:\[(?![^\n]*\]\])[^\n]{0,119})?$/u;
const CODE = /(^|\n)(`{3,}|~{3,})[\s\S]*?(?:\n\2[^\n]*|$)|(`+)(?!`)[^\n]*?[^`\n]\3(?!`)/gu;
/** A line of a quote, a reference, or a title in quotation marks. */
const NAMING = new RegExp(`^[ \\t]{0,3}>[^\\n]*|${REFERENCE.source}|"([^"\\n]+)"|“([^”\\n]+)”`, 'gmu');
/** What makes a link in Markdown and does not lead to the web. */
const TYPED_LINKS = [/!?\[([^[\]\n]*)\]\((?!https?:\/\/)[^()\n]*\)/giu, /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(?!https?:\/\/)[^\n]*$/gimu, /<\/?a\b[^>\n]*>/giu];
const NOTHING_THERE = { task: 'a task that isn\'t there', project: 'a project that isn\'t there', pull: 'a pull request that isn\'t there' };

/**
 * Puts the titles in the places of the references that the model wrote, and makes the first of each a link. The app
 * makes links from ids alone: one that the model typed loses its target, and nothing in a quote or in code is one.
 * `unfinished`: the answer still comes in, so a reference at its end can be half of one.
 */
export function botReferences(answer: string, facts: AnswerFacts, unfinished = false): NamedAnswer {
  const links: BotRef[] = [];
  const unknown: string[] = [];
  const linked = new Set<string>();

  const link = (ref: BotRef, title: string) => {
    const key = JSON.stringify(ref);
    if (linked.has(key)) return escaped(title);
    linked.add(key);
    return `[${escaped(title)}](#ref-${links.push(ref) - 1})`;
  };
  const name = (inside: string, how: 'LINK' | 'WORDS' | 'CODE') => {
    const { kind, ref } = parse(inside, facts.refs);
    if (!kind) return inside;
    const thing = ref && facts.find(ref);
    if (!thing) {
      unknown.push(`[[${inside}]]`);
      return NOTHING_THERE[kind];
    }
    if (how === 'CODE') return thing.title;
    return how === 'LINK' && !thing.gone ? link(ref, thing.title) : escaped(thing.title);
  };
  const titled = (written: string, title: string) => {
    const [task, ...others] = facts.openTasks.filter((candidate) => straight(candidate.title) === title);
    return task && others.length === 0 ? link({ kind: 'TASK', id: task.id }, task.title) : written;
  };
  const named = (text: string, how: 'WORDS' | 'CODE') => text.replace(REFERENCE, (_written, inside: string) => name(inside, how));
  const own = (text: string) => TYPED_LINKS
    .reduce((left, typed) => left.replace(typed, (_link, label: unknown) => (typeof label === 'string' ? label : '')), straight(text))
    .replace(NAMING, (written: string, inside?: string, straight?: string, curly?: string) => {
      if (inside !== undefined) return name(inside, 'LINK');
      const title = straight ?? curly;
      return title === undefined ? named(written, 'WORDS') : titled(named(written, 'WORDS'), title);
    });

  const shown = unfinished ? answer.replace(HALF_REFERENCE, '') : answer;
  let text = '';
  let end = 0;
  for (const code of shown.matchAll(CODE)) {
    text += own(shown.slice(end, code.index)) + named(code[0], 'CODE');
    end = code.index + code[0].length;
  }
  return { text: text + own(shown.slice(end)), links, unknown };
}

/** The same words without links, for a notice of the system, a copy or a list. */
export function plainReferences(answer: string, facts: Pick<AnswerFacts, 'refs' | 'find'>): string {
  return straight(answer).replace(REFERENCE, (_written, inside: string) => {
    const { kind, ref } = parse(inside, facts.refs);
    return kind ? (ref && facts.find(ref)?.title) ?? NOTHING_THERE[kind] : inside;
  });
}

/** Another word than a kind is text of the model in brackets, and a kind without a `ref` names nothing. */
function parse(inside: string, refs: readonly ShortRef[]): { kind?: WrittenKind; ref?: BotRef } {
  const parts = /^(task|project|pull):([^/]*)(?:\/([1-9]\d{0,9}))?$/u.exec(inside.trim());
  if (!parts) return {};
  const kind = parts[1] as WrittenKind;
  const found = refOf(parts[2]!, refs);
  const number = parts[3];
  if (found?.kind !== WRITTEN_KINDS[kind] || (kind === 'pull') !== (number !== undefined)) return { kind };
  if (kind === 'pull') return { kind, ref: { kind: 'PULL_REQUEST', repositoryId: found.targetId, number: Number(number) } };
  return { kind, ref: { kind: kind === 'task' ? 'TASK' : 'PROJECT', id: found.targetId } };
}

/** One agent writes ’ and another ', and a bot sounds like somebody else by that alone. */
function straight(text: string): string {
  return text.replace(/\u2019/gu, '\'');
}

/** A title is a name and no Markdown, whatever stands in it. */
function escaped(title: string): string {
  return title.replace(/\s+/gu, ' ').replace(/[\\`*_{}[\]()<>#+!|~&]/gu, '\\$&');
}
