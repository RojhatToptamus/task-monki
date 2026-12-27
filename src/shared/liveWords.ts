import type { AgentItemRecord } from './agent';
import { AGENT_RUNTIME_LIMITS } from './agentRuntime';

/** What one item of a running turn said or wrote so far, as the host streams it. */
export interface LiveWords {
  kind: 'MESSAGE' | 'COMMAND';
  /** The provider item the words belong to: its stored item's `providerItemId`. */
  itemId: string;
  text: string;
  /** Where `text` begins in the item's whole text, in characters. */
  from: number;
  /** When the words began, by the clock of the turn's own host: their place among its steps. Without it they stand last. */
  begunAt?: string;
}

/** As much text a run holds live as a stored item's payload may carry; the oldest words leave first. */
const MAX_CHARS_PER_RUN = AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes;
/** As much of a running command's output as is held: its newest, since only that is shown until the command ends. */
const MAX_COMMAND_CHARS = 6_000;

/**
 * A run's words with more of one item. Both sides of a connection hold them so, and join them by
 * position: words that came twice stand once, whichever came first.
 */
export function withWords<T extends LiveWords>(held: readonly T[], more: T): T[] {
  const known = held.find((words) => words.itemId === more.itemId);
  const next = known ? held.map((words) => (words === known ? { ...known, ...join(known, more) } : words)) : [...held, more];
  let excess = next.reduce((total, words) => total + words.text.length, 0) - MAX_CHARS_PER_RUN;
  return next.map((words) => {
    const cut = Math.max(0, words.kind === 'COMMAND' ? words.text.length - MAX_COMMAND_CHARS : 0, Math.min(excess, words.text.length));
    excess -= cut;
    return cut > 0 ? { ...words, text: words.text.slice(cut), from: words.from + cut } : words;
  });
}

/** The text that an agent message's stored item holds; empty for any other item. */
export function agentMessageText(item: Pick<AgentItemRecord, 'type' | 'payload'> | undefined): string {
  const text = item?.type === 'AGENT_MESSAGE' ? (item.payload as { text?: unknown } | null)?.text : undefined;
  return typeof text === 'string' ? text : '';
}

function join(one: LiveWords, other: LiveWords): Pick<LiveWords, 'text' | 'from'> {
  const [first, second] = one.from <= other.from ? [one, other] : [other, one];
  const at = second.from - first.from;
  // Words between the two are missing: the later ones stand alone.
  if (at > first.text.length) return { text: second.text, from: second.from };
  return { text: first.text.slice(0, at) + second.text + first.text.slice(at + second.text.length), from: first.from };
}
