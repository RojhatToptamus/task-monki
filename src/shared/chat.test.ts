import { describe, expect, it } from 'vitest';
import { chatTitleFrom, chatWaitCauses, isAgentCommand, nextChatAction, type ChatMessage, type ChatSituation } from './chat';

let order = 0;
function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  order += 1;
  return {
    id: `m${order}`, chatId: 'chat', taskId: 'chat', order, text: 'Do it', delivery: 'NEXT_STEP', state: 'WAITING',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...overrides
  };
}
const quiet = (messages: ChatMessage[], rest: Partial<ChatSituation> = {}): ChatSituation => ({ messages, takesNextStep: true, ...rest });
const working = (messages: ChatMessage[], rest: Partial<ChatSituation> = {}) => quiet(messages, { turn: { status: 'RUNNING' }, ...rest });

describe('what happens to a waiting message', () => {
  it('starts a turn in a quiet chat, and joins one that works', () => {
    const only = message();
    expect(nextChatAction(quiet([only]))).toEqual({ kind: 'START', message: only });
    expect(nextChatAction(working([only]))).toEqual({ kind: 'JOIN', message: only });
  });

  it('sends a correction for the next step before what waits for the end of the turn', () => {
    const later = message({ delivery: 'AFTER_TURN' });
    const correction = message();
    expect(nextChatAction(working([later, correction]))).toEqual({ kind: 'JOIN', message: correction });
    expect(nextChatAction(quiet([later, correction]))).toEqual({ kind: 'START', message: correction });
    expect(chatWaitCauses(working([later, correction])).get(later.id)).toEqual({ kind: 'AFTER_TURN' });
  });

  it.each([
    ['a command of the agent', { text: '/compact' }],
    ['a message with a file', { attachmentIds: ['file'] }],
    ['a message of another chat’s agent', { sender: { chatId: 'other', title: 'Other' } }],
    ['a message with its own agent', { settings: { runtimeId: 'codex' } }],
    ['a question about something in the app', { subject: { kind: 'FILE' as const, path: 'app.ts' } }]
  ])('keeps %s for the start of the next turn', (_label, overrides) => {
    const waits = message(overrides);
    expect(nextChatAction(working([waits]))).toEqual({ kind: 'NONE' });
    expect(chatWaitCauses(working([waits])).get(waits.id)).toEqual({ kind: 'AFTER_TURN' });
    expect(nextChatAction(quiet([waits]))).toEqual({ kind: 'START', message: waits });
  });

  it('waits for the person’s answer, for a starting agent, and where the agent takes nothing while it works', () => {
    const waits = message();
    expect(nextChatAction(working([waits], { asks: true, turn: { status: 'AWAITING_APPROVAL' } }))).toEqual({ kind: 'NONE' });
    expect(chatWaitCauses(working([waits], { asks: true })).get(waits.id)).toEqual({ kind: 'AFTER_ANSWER' });
    expect(nextChatAction(quiet([waits], { turn: { status: 'STARTING' } }))).toEqual({ kind: 'NONE' });
    expect(nextChatAction(working([waits], { takesNextStep: false }))).toEqual({ kind: 'NONE' });
    expect(chatWaitCauses(working([waits], { takesNextStep: false })).get(waits.id)).toEqual({ kind: 'AFTER_TURN' });
  });

  it('names what holds up a quiet chat, and only for the message that is next', () => {
    const [first, second] = [message(), message()];
    const busy = quiet([first, second], { blocker: { kind: 'CAPACITY', working: 6 } });
    expect(nextChatAction(busy)).toEqual({ kind: 'NONE' });
    expect([...chatWaitCauses(busy).values()]).toEqual([{ kind: 'CAPACITY', working: 6 }, { kind: 'EARLIER' }]);
  });

  it('leaves held messages alone and lets a new one go first', () => {
    const held = message({ held: true });
    const fresh = message();
    const pause = { cause: 'STOPPED' as const, at: '2026-01-01T00:00:00Z' };
    expect(nextChatAction(quiet([held], { pause }))).toEqual({ kind: 'NONE' });
    expect(chatWaitCauses(quiet([held], { pause })).get(held.id)).toEqual({ kind: 'PAUSED', pause });
    expect(nextChatAction(quiet([held, fresh], { pause }))).toEqual({ kind: 'START', message: fresh });
  });

  it('never sends what was set aside by going back', () => {
    expect(nextChatAction(quiet([message({ setAside: { version: 'v' } })]))).toEqual({ kind: 'NONE' });
  });
});

it('knows a command by its first characters only', () => {
  expect(isAgentCommand('/review the diff')).toBe(true);
  expect(isAgentCommand('look at /etc/hosts')).toBe(false);
  expect(isAgentCommand('/ is the root')).toBe(false);
});

it('names a chat by its first words', () => {
  expect(chatTitleFrom('  why a cookie\n at all? ')).toBe('why a cookie at all?');
  expect(chatTitleFrom('The session must survive a reload of the page without a cookie of its own')).toBe('The session must survive a reload of the page without a…');
});
