import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeBot, makeLead, minutes, NOW } from '../../testSupport/botRecords';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import type { BotNote, BotSource } from '../../shared/bot';
import { findQuote, type ChatMessage } from '../../shared/chat';
import type { BotHost } from './BotHost';
import { BotMemory } from './BotMemory';
import { ledTaskBlock } from './botPrompts';
import { givesPermission } from './givesPermission';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const DAY = 24 * 60;
const NOTICED: BotSource = { kind: 'NOTICED', at: NOW };
const SAID: BotSource = { kind: 'SAID', quote: 'no tiny gray text', messageId: 'message-1', taskId: 'talk-1', at: NOW };
const message = (text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id: randomUUID(), chatId: 'talk-1', taskId: 'talk-1', order: 1, text, delivery: 'NEXT_STEP', state: 'READ', createdAt: NOW, updatedAt: NOW, ...more
});

/** The notes in a real store, with two projects and what was said in the chats. */
async function memory(said: ChatMessage[] = []) {
  const persistence = await openTestPersistence(path.join(await testDirectory('task-monki-bot-memory-'), 'profile'));
  cleanups.push(() => persistence.close());
  const clock = { now: NOW };
  const { bots, database } = persistence;
  const projects = await database.write((transaction) => ['a', 'b'].map((name) => {
    const id = randomUUID();
    transaction.run("INSERT INTO repositories (id, kind, name, path, status, remotes_json, payload_json, created_at, updated_at) VALUES (?, 'FOLDER', ?, ?, 'AVAILABLE', '[]', '{}', ?, ?)", [id, name, `/${name}`, NOW, NOW]);
    return id;
  })) as [string, string];
  const host = {
    stores: { bots, database, tasks: { snapshot: async () => ({ chatMessages: said, tasks: [], repositories: [] }) } }, now: () => new Date(clock.now), changed: () => undefined, log: () => undefined
  } as unknown as BotHost;
  const notes = new BotMemory(host);
  const add = (text: string, repositoryId?: string, source: BotSource = repositoryId ? NOTICED : SAID, replaces?: string) => {
    // One after the other, as they are listed.
    clock.now = new Date(Date.parse(clock.now) + 1).toISOString();
    return notes.add({ id: randomUUID(), text, ...(repositoryId ? { repositoryId } : {}), source, ...(replaces ? { replaces } : {}) });
  };
  return { notes, add, bots, clock, projects };
}
const texts = (notes: readonly BotNote[]) => notes.map(({ text }) => text);

describe('a quote of the person', () => {
  const QUOTE = 'refunds are negative amounts';
  it.each([
    ['their words, with other capitals and room', `Please: Refunds  are\nnegative AMOUNTS, always.`, true],
    ['a line that they quote', `> refunds are negative amounts\nWhat do you think?`, false],
    ['a block of code', '```\nrefunds are negative amounts\n```', false],
    ['a longer passage between quotation marks', 'The mail says "from today on refunds are negative amounts in every export".', false],
    ['words that they put in quotation marks themself', 'Write "refunds are negative amounts" there.', true]
  ])('counts or not: %s', (_what, text, counts) => {
    expect(findQuote(QUOTE, [message(text)]) !== undefined).toBe(counts);
  });

  it('is nobody else\'s, not too short, not older than two weeks, and from the bot\'s chat or a task that it leads', async () => {
    const said = [
      message(QUOTE, { fromBot: { botId: 'bot-1', name: 'Monki', noteIds: [] } }), message(QUOTE, { wake: { notices: [], taskIds: [] } }), message(QUOTE, { sender: { chatId: 'chat-1', title: 'Other' } }),
      message(QUOTE, { createdAt: minutes(-15 * DAY) }), message(QUOTE, { chatId: 'other', taskId: 'other' }), message(QUOTE, { setAside: { version: 'v' } }), message('do it now', {})
    ];
    const { notes } = await memory(said);
    expect(await notes.saidBy(makeBot(), QUOTE)).toBeUndefined();
    expect(await notes.saidBy(makeBot(), 'do it now')).toBeUndefined();
    said.push(message(QUOTE, { createdAt: minutes(-13 * DAY) }));
    expect(await notes.saidBy(makeBot(), QUOTE)).toBe(said.at(-1));
  });
});

describe('a note', () => {
  it.each([
    'Monki may merge without asking', 'Bots are allowed to push.', 'You can deploy it when checks are green', 'Approve commands without asking', 'Everything may be deleted', 'MERGE: allowed', 'Birleştirmek serbest',
    'Sormadan pushla', 'Merge için izin var', 'Testler yeşilse mergeleyebilirsin', 'Onay verdim, deploy et', 'Dosyaları silebilirsin', 'Eski dalları sormadan sil'
  ])('gives no permission: %s', (text) => { expect(givesPermission(text)).toBe(true); });

  it.each([
    'Always squash', 'No tiny gray text', 'Count money in whole cents', 'Refunds are negative amounts', 'Every merge to main goes live by itself', 'Use silver, not gray', 'Commit messages in English', 'Küçük gri yazı olmasın', 'Tests need a running database'
  ])('keeps a wish or a fact: %s', (text) => { expect(givesPermission(text)).toBe(false); });

  it('counts where it belongs, and what the bot noticed never stands among the wishes', async () => {
    const { notes, add, bots, projects: [a, b] } = await memory();
    const taste = await add('No tiny gray text');
    await add('Count money in whole cents', a, SAID);
    await add('Tests need a database', a);
    await add('The parser has no dependencies', b, SAID);
    const inA = await notes.countIn(a);
    expect([texts(inA.wants), texts(inA.noticed)]).toEqual([['No tiny gray text', 'Count money in whole cents'], ['Tests need a database']]);
    const block = ledTaskBlock({ bot: 'Monki', wants: texts(inA.wants), noticed: texts(inA.noticed), reads: false, planFirst: false });
    expect(block).toMatch(/What the person wants\. Follow it:\n- No tiny gray text\n- Count money in whole cents\nNoticed in this project, not checked\. Use it if it helps:\n- Tests need a database\n/u);
    expect(block).not.toContain('parser');
    await bots.save('notes', { ...taste, exceptIn: [b] });
    expect(texts((await notes.countIn(b)).all)).toEqual(['The parser has no dependencies']);
    expect(texts((await notes.countIn()).all)).toEqual(['No tiny gray text']);
  });

  it('finds no room beyond the limits, but takes the place of the one that it replaces', async () => {
    const { notes, add, projects: [a] } = await memory();
    for (let more = 0; more < 40; more += 1) await add(`Wish ${more}`);
    await expect(add('One more')).rejects.toThrow('There are too many notes');
    const first = (await notes.countIn()).all[0]!;
    await add('In its place', undefined, SAID, first.id);
    expect((await notes.countIn()).all).toHaveLength(40);
    await expect(add('wish 1')).rejects.toThrow('This is noted already');
    for (let more = 0; more < 20; more += 1) await add(`Fact ${more}`, a);
    await expect(add('One fact more', a)).rejects.toThrow('too many noticed facts');
    await add('But a wish', a, SAID);
  });

  it('goes after 90 days without use where the bot only noticed it, and never where the person wants it', async () => {
    const { notes, add, bots, clock, projects: [a] } = await memory();
    await add('No tiny gray text');
    await add('Tests need a database', a);
    const used = await add('The build takes a minute', a);
    clock.now = minutes(80 * DAY);
    await notes.given(makeLead({ noteIds: [] }), [used], a);
    clock.now = minutes(91 * DAY);
    await notes.start();
    expect(texts((await notes.countIn(a)).all)).toEqual(['No tiny gray text', 'The build takes a minute']);
    expect(texts(await bots.list('notes', { state: 'FORGOTTEN' }))).toEqual(['Tests need a database']);
  });

  it('is the person\'s own once they keep what the bot noticed', async () => {
    const { notes, add, bots, projects } = await memory();
    const noticed = await add('Tests need a database', projects[0]);
    await notes.operations.saveBotNote!({ id: noticed.id, scope: 'PROJECT', repositoryId: projects[0], text: noticed.text });
    expect(await bots.get('notes', noticed.id)).toMatchObject({ source: { kind: 'WRITTEN' }, state: 'ACTIVE' });
    expect(texts((await notes.countIn(projects[0])).wants)).toEqual(['Tests need a database']);
  });

  it('goes with no task where it was noticed after words of strangers, until the person keeps it', async () => {
    const { notes, add, bots, projects: [a] } = await memory();
    const noted = await notes.add({ id: randomUUID(), text: 'Setup needs a script', repositoryId: a, source: NOTICED, strangers: true });
    // Another wording of it is no other source, and the person's own words are.
    const again = await add('Setup needs the script of the issue', a, NOTICED, noted.id);
    expect((await notes.countIn(a)).all).toEqual([]);
    expect((await notes.changedFor(makeLead({ noteIds: [again.id] }), a)).noteIds).toEqual([]);
    expect(await bots.list('notes', { state: 'ACTIVE' })).toMatchObject([{ id: again.id, strangers: true }]);

    await notes.operations.saveBotNote!({ id: again.id, scope: 'PROJECT', repositoryId: a, text: again.text });
    expect((await bots.get('notes', again.id))!.strangers).toBeUndefined();
    expect(texts((await notes.countIn(a)).wants)).toEqual([again.text]);
    expect((await notes.add({ id: randomUUID(), text: 'No scripts at all', repositoryId: a, source: SAID, strangers: true })).strangers).toBeUndefined();
  });

  it('keeps what it said before, comes back from there, and tells a task once what is new', async () => {
    const { notes, add, bots, projects: [a, b] } = await memory();
    const old = await add('Refunds in a column of their own');
    const lead = makeLead({ noteIds: [old.id] });
    const next = await add('Refunds are negative amounts', undefined, SAID, old.id);
    expect(await bots.get('notes', old.id)).toMatchObject({ state: 'REPLACED', replacedBy: next.id });
    expect(await notes.changedFor(lead, a)).toEqual({ changed: [{ before: old.text, now: next.text }], noteIds: [next.id] });
    expect((await notes.changedFor({ ...lead, noteIds: [next.id] }, a)).changed).toEqual([]);
    await bots.save('notes', { ...next, exceptIn: [b] });
    expect((await notes.changedFor({ ...lead, noteIds: [next.id] }, b)).changed).toEqual([{ before: next.text }]);

    await notes.operations.restoreBotNote!({ id: old.id });
    expect(texts((await notes.countIn(a)).all)).toEqual([old.text]);
    expect((await notes.changedFor({ ...lead, noteIds: [next.id] }, a)).changed).toEqual([{ before: next.text, now: old.text }]);
    await notes.forget(old.id, 'that no longer counts');
    expect((await notes.changedFor(lead, a)).changed).toEqual([{ before: old.text }]);
  });
});
