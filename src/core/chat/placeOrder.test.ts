import { describe, expect, it } from 'vitest';
import type { TaskSnapshot } from '../../shared/contracts';
import { placeFor, waitingAhead } from './placeOrder';

const BOT = { botId: 'bot', name: 'Monki', noteIds: [] };
const at = (minute: number) => `2026-12-28T20:${String(minute).padStart(2, '0')}:00.000Z`;
/** Chats that wait with one message each. */
function state(chats: Array<{ id: string; kind?: 'TALK'; ofBot?: true; held?: true; works?: true; order?: number; minute: number }>) {
  return {
    tasks: chats.map(({ id, kind = 'NORMAL' }) => ({ id, kind })), runs: chats.filter(({ works }) => works).map(({ id }) => ({ taskId: id, status: 'RUNNING' })),
    chatMessages: chats.map(({ id, ofBot, held, order = 1, minute }) => ({ id: `${id}-message`, chatId: id, taskId: id, order, state: 'WAITING', createdAt: at(minute), ...(ofBot ? { fromBot: BOT } : {}), ...(held ? { held } : {}) }))
  } as unknown as TaskSnapshot;
}

describe('a free place', () => {
  it('goes to the person, then to what a task waits for, a review, new work and a question to several', () => {
    const waiting = state([{ id: 'person', minute: 9 }, { id: 'answer', ofBot: true, order: 4, minute: 8 }, { id: 'new', ofBot: true, minute: 1 }, { id: 'question', kind: 'TALK', ofBot: true, minute: 0 }]);
    const ahead = (place: Parameters<typeof waitingAhead>[1]['place'], chatId?: string) => waitingAhead(waiting, { place, since: at(1), ...(chatId ? { chatId } : {}) });
    expect([ahead('ANSWER', 'answer'), ahead('REVIEW'), ahead('NEW', 'new'), ahead('QUESTION', 'question')]).toEqual([1, 2, 2, 3]);
  });

  it('goes to who waits longer of the same sort, and not to a chat that waits for something else', () => {
    const waiting = state([{ id: 'older', ofBot: true, minute: 1 }, { id: 'younger', ofBot: true, minute: 3 }, { id: 'held', minute: 0, held: true }, { id: 'working', minute: 0, works: true }]);
    expect(waitingAhead(waiting, { place: 'NEW', since: at(3), chatId: 'younger' })).toBe(1);
    expect(waitingAhead(waiting, { place: 'NEW', since: at(1), chatId: 'older' })).toBe(0);
  });

  it('counts whatever no bot wrote as the person\'s', () => {
    expect([placeFor({ order: 3 }, false), placeFor({ order: 1, fromBot: BOT }, true), placeFor({ order: 1, fromBot: BOT }, false), placeFor({ order: 2, fromBot: BOT }, false)]).toEqual(['PERSON', 'QUESTION', 'NEW', 'ANSWER']);
  });
});
