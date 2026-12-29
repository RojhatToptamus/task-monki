import type { ShortRef } from '../../shared/bot';
import { factsAt, plainReferences } from '../../shared/botReferences';
import type { Repository, TaskSnapshot } from '../../shared/contracts';
import type { BotFindings } from '../../shared/host/operations/bots';
import type { BotOperations } from '../../shared/host/operations';
import { BotPart } from './BotHost';
import { namesIn } from './BotPages';
import { BotReader } from './BotReader';
import { isProject } from './BotSheet';
import { bestOf, folded, talkOf, wantedIn } from './oldWords';

/** Of each kind. */
const MOST = 10;
/** So much of a line is shown, and so much of it stands before the word that was found. */
const ROOM = 120;
const BEFORE = 30;
/** A person types several letters in this time, and no branch has to be read again for each. */
const FRESH_MS = 10_000;

interface Names { commit: string; names: readonly string[]; readAt: number }

/** What the person finds of their bots: words of the talks, notes, and files of the projects by their names. */
export class BotFind extends BotPart {
  private readonly reader = new BotReader(this.host.work);
  private readonly known = new Map<string, Promise<Names>>();

  override readonly operations: Partial<BotOperations> = { findInBots: ({ words }) => this.find(words) };

  private async find(words: string): Promise<BotFindings> {
    const { bots, tasks } = this.host.stores;
    const all = await tasks.snapshot();
    const projects = all.repositories.filter(isProject);
    const wanted = wantedIn(words);
    const [talks, notes, files] = await Promise.all([
      Promise.all((await bots.bots()).map(async (bot) => {
        const refs = await bots.shortIds(bot.id);
        return talkOf(bot, all, await bots.list('said', { bot_id: bot.id })).map((told) => ({ ...told, text: told.by === 'BOT' ? asRead(told, refs, all) : told.text, botId: bot.id }));
      })),
      bots.list('notes', { state: 'ACTIVE' }), this.files(projects, words)
    ]);
    return {
      said: bestOf(talks.flat(), wanted, MOST).map(({ botId, messageId, at, text }) => ({ botId, ...(messageId ? { messageId } : {}), at, text: lineOf(text, wanted) })),
      notes: bestOf(notes.map((note) => ({ note, at: note.createdAt, text: note.text })), wanted, MOST).map(({ note }) => note),
      files
    };
  }

  /** Files whose path holds each typed word, first those whose own name does. */
  private async files(projects: readonly Repository[], words: string): Promise<BotFindings['files']> {
    const typed = folded(words).split(/\s+/u).filter(Boolean);
    if (!typed.length) return [];
    for (const id of this.known.keys()) if (!projects.some((project) => project.id === id)) this.known.delete(id);
    const found = await Promise.all(projects.map(async (project) => {
      // A project that cannot be read now has no file to show, and the others do.
      const { names } = await this.namesOf(project).catch(() => ({ names: [] as string[] }));
      return names.flatMap((path) => {
        const [whole, own] = [folded(path), folded(path.slice(path.lastIndexOf('/') + 1))];
        return typed.every((word) => whole.includes(word)) ? [{ repositoryId: project.id, path, own: typed.every((word) => own.includes(word)) }] : [];
      });
    }));
    return found.flat().sort((left, right) => Number(right.own) - Number(left.own) || left.path.length - right.path.length).slice(0, MOST).map(({ repositoryId, path }) => ({ repositoryId, path }));
  }

  /** The names on the default branch, read again once it moved. */
  private namesOf({ id, path: folder }: Repository): Promise<Names> {
    const before = this.known.get(id);
    const read = (async () => {
      const old = await before?.catch(() => undefined);
      const readAt = this.host.now().getTime();
      if (old && readAt - old.readAt < FRESH_MS) return old;
      const { commit } = await this.host.work.defaultTip(id);
      return old?.commit === commit ? { ...old, readAt } : { commit, names: await this.reader.names({ kind: 'BRANCH', repositoryId: id, folder }, ['--', '.']), readAt };
    })();
    this.known.set(id, read);
    return read;
  }
}

/** A bot's words as the page shows them: with names in place of its short ids, and without the marks of Markdown. */
function asRead({ text, at }: { text: string; at: string }, refs: readonly ShortRef[], all: TaskSnapshot): string {
  const nameOf = namesIn(all);
  const named = plainReferences(text, factsAt({ refs, find: (ref) => { const title = nameOf(ref); return title === undefined ? undefined : { title }; } }, at));
  return named.replace(/^[ \t]*(?:#{1,6} |> ?|[-*+] |\d+[.)] )/gmu, '').replace(/\*\*|__|`/gu, '');
}

/** The line with the most of the words, from a little before the first of them. The page finds its place by it, so it is never put together from two. */
function lineOf(text: string, wanted: readonly string[]): string {
  const [best = ''] = text.split(/\r?\n/u).map((line) => ({ line: line.trim(), hits: wanted.filter((word) => folded(line).includes(word)).length })).sort((left, right) => right.hits - left.hits).map(({ line }) => line);
  if (best.length <= ROOM) return best;
  const at = Math.min(...wanted.map((word) => folded(best).indexOf(word)).filter((index) => index >= 0));
  const from = at <= BEFORE ? 0 : best.indexOf(' ', at - BEFORE) + 1;
  const end = best.length - from <= ROOM ? best.length : Math.max(from + 1, best.lastIndexOf(' ', from + ROOM));
  return `${from ? '…' : ''}${best.slice(from, end)}${end < best.length ? '…' : ''}`;
}
