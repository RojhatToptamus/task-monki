import type { Bot, BotSaid } from '../../shared/bot';
import { botAnswer, isPersonsWord } from '../../shared/chat';
import type { TaskSnapshot } from '../../shared/contracts';

/*
 * Finds what was said long ago. The bot's own search and the person's use the same one, so what one of them finds the other
 * finds too.
 */

/** Of a passage that a bot reads. */
const ROOM = 900;

/** Letters without their marks and their case. */
export const folded = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/gu, 'i');

/** What to look for: each word of three letters or more, without the end that a language may give it. */
export function wantedIn(words: string): string[] {
  return [...new Set(folded(words).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2))].map((word) => word.slice(0, Math.max(5, word.length - 3)));
}

/** Those that hold the words. The best and newest first. */
export function bestOf<T extends { at: string; text: string }>(entries: readonly T[], wanted: readonly string[], most: number): T[] {
  return entries.map((entry) => ({ entry, hits: wanted.filter((word) => folded(entry.text).includes(word)).length })).filter(({ hits }) => hits > 0)
    .sort((left, right) => right.hits - left.hits || right.entry.at.localeCompare(left.entry.at)).slice(0, most).map(({ entry }) => entry);
}

/** The words around the first hit. */
export function around(text: string, wanted: readonly string[]): string {
  if (text.length <= ROOM) return text;
  const at = Math.min(...wanted.map((word) => folded(text).indexOf(word)).filter((index) => index >= 0));
  const from = Math.max(0, at - ROOM / 3);
  return `${from ? '…' : ''}${text.slice(from, from + ROOM).trim()}…`;
}

export interface Told { at: string; by: 'PERSON' | 'BOT'; text: string; /** Of the person. */ messageId?: string }

/** Both sides of the talk with a bot. `besides`: a turn whose words do not count, because it reads them now. */
export function talkOf(bot: Pick<Bot, 'taskId'>, all: Pick<TaskSnapshot, 'chatMessages' | 'runs'>, said: readonly BotSaid[], besides?: string): Told[] {
  const messages = all.chatMessages.filter((message) => message.chatId === bot.taskId && !message.setAside);
  const theirs = messages.filter((message) => isPersonsWord(message) && (besides === undefined || message.runId !== besides));
  const answered = new Set(theirs.map(({ runId }) => runId));
  return [
    ...theirs.map(({ createdAt, text, id }): Told => ({ at: createdAt, by: 'PERSON', text, messageId: id })),
    ...all.runs.filter((run) => run.chatId === bot.taskId && answered.has(run.id) && run.endedAt).map((run): Told => ({ at: run.endedAt!, by: 'BOT', text: botAnswer(run, all.runs, messages) })),
    ...said.map(({ at, text }): Told => ({ at, by: 'BOT', text }))
  ];
}
