import { isTurnUnderWay, waitingInOrder, type ChatMessage } from '../../shared/chat';
import type { TaskSnapshot } from '../../shared/contracts';

/**
 * Who gets a free place first where a bot has work too: what the person or another chat wrote, what a task of the bot
 * waits for, a review, new work, and a question to several agents.
 */
export const PLACE_ORDER = ['PERSON', 'ANSWER', 'REVIEW', 'NEW', 'QUESTION'] as const;
export type PlaceFor = (typeof PLACE_ORDER)[number];

export function placeFor(message: Pick<ChatMessage, 'fromBot' | 'order'>, ofTalk: boolean): PlaceFor {
  if (!message.fromBot) return 'PERSON';
  return message.order > 1 ? 'ANSWER' : ofTalk ? 'QUESTION' : 'NEW';
}

/** How many chats wait for a place before this one: those that go first, and of the same sort those that wait longer. */
export function waitingAhead(state: Pick<TaskSnapshot, 'tasks' | 'chatMessages' | 'runs'>, own: { place: PlaceFor; since: string; chatId?: string }): number {
  const busy = new Set(state.runs.filter(({ status }) => isTurnUnderWay(status)).map(({ taskId }) => taskId));
  return state.tasks.filter((task) => {
    if (task.id === own.chatId || task.botId || busy.has(task.id)) return false;
    const [next] = waitingInOrder(state.chatMessages.filter(({ chatId }) => chatId === task.id));
    if (!next) return false;
    const before = PLACE_ORDER.indexOf(placeFor(next, task.kind === 'TALK')) - PLACE_ORDER.indexOf(own.place);
    return before < 0 || (before === 0 && next.createdAt < own.since);
  }).length;
}
