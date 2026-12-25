import { expect, it } from 'vitest';
import type { ChatListEntry } from '../../../shared/chat';
import { TEST_NOW } from '../../../testSupport/rendererRecords';
import { chatListGroups, chatNotices } from './chatList';

const entry = (taskId: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry => ({
  taskId, chatId: taskId, title: `Chat ${taskId}`, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, at: TEST_NOW, sides: [], ...overrides
});

it('puts chats that wait for the person first and keeps the host\'s order in each part', () => {
  const groups = chatListGroups([entry('a'), entry('b', { state: 'NEEDS_PERSON', needs: 'QUESTION' }), entry('c', { state: 'WORKING' }), entry('d', { state: 'NEEDS_PERSON', needs: 'FAILED' })]);
  expect(groups.needs.map((chat) => chat.taskId)).toEqual(['b', 'd']);
  expect(groups.recent.map((chat) => chat.taskId)).toEqual(['a', 'c']);
});

const asks = { state: 'NEEDS_PERSON', needs: 'QUESTION' } as const;
const works = { state: 'WORKING' } as const;
it.each([
  ['a working chat asks a question', works, asks, 'Asks a question'],
  ['a chat that asked a question now asks for permission', asks, { state: 'NEEDS_PERSON', needs: 'PERMISSION' }, 'Asks for permission'],
  ['a turn ends unseen', works, { state: 'QUIET', unread: true }, 'Finished'],
  ['a turn fails', works, { state: 'NEEDS_PERSON', needs: 'FAILED' }, 'Did not finish'],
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
