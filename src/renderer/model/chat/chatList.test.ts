import { expect, it } from 'vitest';
import type { ChatListEntry } from '../../../shared/chat';
import { TEST_NOW } from '../../../testSupport/rendererRecords';
import { chatGroups, chatNotices, chatRow, heldGroups, isBusy, needsWords, rowWord, type ChatGroup, type ChatRow } from './chatList';

const entry = (taskId: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry => ({
  taskId, chatId: taskId, title: `Chat ${taskId}`, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, answered: false, at: TEST_NOW, sides: [], ...overrides
});

const row = (id: string, overrides: Partial<ChatRow> = {}): ChatRow => ({ ...chatRow(entry(id), 'billing'), ...overrides });
const NOW = new Date(2026, 5, 10, 15);
const day = (days: number) => new Date(2026, 5, 10 - days, 9).toISOString();
const shape = (groups: readonly ChatGroup[]) => groups.map((group) => `${group.label}: ${group.rows.map(({ id }) => id).join(' ')}`);

it('puts those that need the person first, then the pinned ones in their own order, then the rest by day', () => {
  const rows = [
    row('today', { at: day(0) }), row('asks', { at: day(0), state: 'NEEDS_PERSON', needs: 'QUESTION', pinned: 1 }), row('second', { at: day(0), pinned: 3 }),
    row('yesterday', { at: day(1) }), row('week', { at: day(6) }), row('first', { at: day(8), pinned: 2 }), row('older', { at: day(30) })
  ];
  expect(shape(chatGroups(rows, { order: 'TIME', now: NOW }))).toEqual(['Needs you: asks', 'Pinned: first second', 'Today: today', 'Yesterday: yesterday', 'Last 7 days: week', 'Older: older']);
  // The open chat says itself what it needs: its row stays where it is.
  expect(shape(chatGroups(rows, { order: 'TIME', open: 'asks', now: NOW }))[0]).toBe('Pinned: asks first second');
});

it('groups the rest by repository, by name, with those of none last', () => {
  const { repository: _none, ...bare } = row('bare');
  const rows = [bare, row('w', { repository: 'website' }), row('b1'), row('b2')];
  expect(shape(chatGroups(rows, { order: 'REPOSITORY', now: NOW }))).toEqual(['billing: b1 b2', 'website: w', 'No repository: bare']);
});

it('keeps every row in its place while the person is on the list, with its new state', () => {
  const before = chatGroups([row('a', { at: day(0) }), row('b', { at: day(0) }), row('c', { at: day(1) })], { order: 'TIME', now: NOW });
  const next = chatGroups([row('new', { at: day(0) }), row('b', { at: day(0), state: 'NEEDS_PERSON', needs: 'QUESTION' }), row('a', { at: day(0), unread: true })], { order: 'TIME', now: NOW });
  const held = heldGroups(before, next, undefined);
  expect(shape(held)).toEqual(['Today: a b']);
  expect(held[0]!.rows.map(({ state, unread }) => [state, unread])).toEqual([['QUIET', true], ['NEEDS_PERSON', false]]);
  // The chat that the person begins is not kept from them.
  expect(shape(heldGroups(before, next, 'new'))).toEqual(shape(next));
});

it.each([
  [{ state: 'WORKING' }, 'Working', undefined], [{ state: 'WAITING' }, 'Waiting', undefined], [{ unread: true }, 'New', 'new'],
  [{ state: 'NEEDS_PERSON', needs: 'FAILED', failed: true, unread: true }, 'Failed', 'blocked'], [{ failed: true }, 'Failed', undefined],
  [{ state: 'NEEDS_PERSON', needs: 'COMMAND' }, 'Asks', 'waiting'], [{}, undefined, undefined]
] as const)('says the state of %o in one word', (state, text, tone) => {
  expect(rowWord(row('a', state), false)?.text).toBe(text);
  expect(rowWord(row('a', state), false)?.tone).toBe(tone);
  expect(rowWord(row('a', state), true)).toBeUndefined();
});

it('says what is asked, and that an agent which asks is still at work', () => {
  expect(needsWords({ needs: 'COMMAND', command: "/bin/zsh -lc 'npm install'\n" })).toMatch(/^Asks to run/u);
  expect(needsWords({ needs: 'HELD', held: 'SIGNED_OUT' })).toBe('Needs you to sign in');
  expect(isBusy(row('a', { state: 'NEEDS_PERSON', needs: 'FILES' }))).toBe(true);
  expect(isBusy(row('a', { state: 'NEEDS_PERSON', needs: 'FAILED' }))).toBe(false);
});

const asks = { state: 'NEEDS_PERSON', needs: 'QUESTION' } as const;
const works = { state: 'WORKING' } as const;
it.each([
  ['a working chat asks a question', works, asks, 'Asks a question'],
  ['a chat that asked a question now asks for permission', asks, { state: 'NEEDS_PERSON', needs: 'PERMISSION' }, 'Asks for permission'],
  ['a turn ends unseen', works, { state: 'QUIET', unread: true }, 'Finished'],
  ['a turn fails', works, { state: 'NEEDS_PERSON', needs: 'FAILED' }, 'Did not finish'],
  ['a command waits for a yes', works, { state: 'NEEDS_PERSON', needs: 'COMMAND', command: "/bin/zsh -lc 'npm install'" }, 'Asks to run npm install'],
  ['a turn ends that the person already saw', works, { state: 'QUIET', unread: false }, undefined],
  ['a question still waits', asks, asks, undefined],
  ['a question is answered', asks, works, undefined],
  ['a quiet chat becomes unread by itself', {}, { unread: true }, undefined]
] as const)('gives a notice only for news: %s', (_name, before, after, body) => {
  const notices = chatNotices([entry('a', before)], [entry('a', after)], () => false);
  expect(notices).toEqual(body ? [{ taskId: 'a', title: 'Chat a', body }] : []);
});

it('gives no notice for the chat on the screen, or for one the list had not read before', () => {
  expect(chatNotices([entry('a', works)], [entry('a', asks), entry('new', asks)], (taskId) => taskId === 'a')).toEqual([]);
});
