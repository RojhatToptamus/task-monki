import { agentOf, whoWorks } from '../../../shared/agentWords';
import type { BotLeadStory, BotLogEntry } from '../../../shared/bot';
import { formatClock, formatSpan } from './botTime';
import { pluralize } from '../formatting';

export interface LifeStep { at: string; words: string; note?: string }
export interface LifeLine { words: string; steps: LifeStep[] }

/** The life of a led task in one line, and what happened with its times. It says only what the log and the records hold. */
export function lifeLine({ log, questions, lead }: Pick<BotLeadStory, 'log' | 'questions' | 'lead'>): LifeLine | undefined {
  const of = (kind: BotLogEntry['kind']) => log.filter((entry) => entry.kind === kind);
  const [started] = of('STARTED');
  const merged = of('MERGED').at(-1);
  const asked = questions.filter(({ state }) => state !== 'WITHDRAWN');
  const reviews = of('REVIEWED').length;
  // A check that is still red was not repaired.
  const repaired = lead.repairs > 0 && lead.state === 'ENDED' ? lead.repairs : 0;
  const parts = [
    started && 'started',
    asked.length > 0 && `asked you ${times(asked.length)}`,
    ...of('HANDED_OVER').map(({ note }) => note && lower(firstSentence(note))),
    reviews > 0 && (reviews === 1 ? 'reviewed' : `reviewed ${times(reviews)}`),
    repaired > 0 && (repaired === 1 ? 'fixed a red check' : `fixed ${pluralize(repaired, 'red check')}`),
    !merged && of('STOPPED').length > 0 && 'stopped',
    merged && (started ? `merged in ${formatSpan(Date.parse(merged.at) - Date.parse(started.at))}` : 'merged')
  ].filter((part): part is string => Boolean(part));
  if (!parts.length) return undefined;
  const words = parts.join(', ');
  return { words: words.charAt(0).toUpperCase() + words.slice(1), steps: stepsOf({ log, questions: asked, lead }, repaired) };
}

function stepsOf({ log, questions, lead }: Pick<BotLeadStory, 'log' | 'questions' | 'lead'>, repaired: number): LifeStep[] {
  const first = lead.before[0] ?? lead.use;
  return [
    ...log.flatMap((entry): LifeStep[] => {
      if (entry.kind === 'TURN') return [];
      if (entry.kind === 'STARTED') return [{ at: entry.at, words: `Started with ${whoWorks(first)}` }];
      if (entry.kind === 'LIMIT') return [{ at: entry.at, words: entry.words, ...(entry.note ? { note: entry.note } : {}) }];
      // The first sentence names what happened, and the rest says more about it.
      const said = firstSentence(entry.note ?? entry.words);
      const rest = (entry.note ?? '').slice(said.length).replace(/^[.:]\s*/u, '');
      return [{ at: entry.at, words: said, ...(rest ? { note: rest } : {}) }];
    }),
    ...questions.map(({ createdAt, words, answers, answer }) => ({
      at: createdAt, words: `Asked you: ${words}`,
      ...(answer ? { note: `${answer.words ? `You said “${answer.words}”` : `You chose “${answers[answer.index ?? 0]}”`} at ${formatClock(answer.at)}` } : {})
    })),
    ...(repaired && lead.cause ? [{ at: lead.cause.at, words: `${agentOf(lead.use.agent)} fixed a red check`, note: lead.cause.words }] : [])
  ].sort((left, right) => left.at.localeCompare(right.at));
}

function firstSentence(text: string): string {
  return /^[^.:]*/u.exec(text)![0].trim() || text;
}

function lower(words: string): string {
  // An agent has a name.
  return /^[A-Z][a-z]+ took over/u.test(words) ? words : words.charAt(0).toLowerCase() + words.slice(1);
}

function times(count: number): string {
  return count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`;
}
