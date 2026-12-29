import { describe, expect, it, vi } from 'vitest';
import { minutes, NOW } from '../../testSupport/botRecords';
import type { BotHost } from './BotHost';
import type { BotMemory } from './BotMemory';
import type { BotSheet } from './BotSheet';
import { BotTurns } from './BotTurns';

/** A turn of a bot that a message of the person opened, or the app. */
function turnOf(opened: 'PERSON' | 'APP') {
  const [clock, bot] = [{ now: NOW }, { taskId: 'talk-1', aliveAt: NOW } as { taskId: string; aliveAt: string; awakeAt?: string }];
  const voice = { endTurn: vi.fn(async () => undefined) };
  const message = { runId: 'run-1', ...(opened === 'APP' ? { wake: { notices: ['News.'], taskIds: [] } } : {}) };
  const turns = new BotTurns({
    voice, log: () => undefined, now: () => new Date(clock.now),
    stores: {
      bots: { bots: async () => [bot] },
      tasks: { getRun: async (id: string) => ({ id, mode: 'BOT', chatId: 'talk-1', taskId: 'talk-1', startedAt: NOW }), listChatMessages: async () => [message] }
    }
  } as unknown as BotHost, {} as BotSheet, {} as BotMemory);
  return { voice, clock, bot, calls: async (count: number) => (await Promise.all(Array.from({ length: count }, () => turns.mayCall('run-1')))).filter(Boolean).length };
}

describe('a turn of a bot', () => {
  it.each([['PERSON', 60], ['APP', 16]] as const)('that %s opened has %i calls, and ends by the app where it does not stop', async (opened, most) => {
    const s = turnOf(opened);
    expect(await s.calls(most + 2)).toBe(most);
    expect(s.voice.endTurn).not.toHaveBeenCalled();
    await s.calls(1);
    expect(s.voice.endTurn).toHaveBeenCalledWith('run-1');
  });

  it('has ten minutes', async () => {
    const s = turnOf('PERSON');
    expect(await s.calls(3)).toBe(3);
    [s.clock.now, s.bot.aliveAt] = [minutes(10), minutes(9)];
    expect(await s.calls(2)).toBe(0);
    expect(s.voice.endTurn).not.toHaveBeenCalled();
    await s.calls(1);
    expect(s.voice.endTurn).toHaveBeenCalledOnce();
  });

  it.each(['before', 'after'] as const)('has its ten minutes awake, where a tool is called %s the app gave its first sign after a sleep', async (first) => {
    const s = turnOf('PERSON');
    expect(await s.calls(1)).toBe(1);
    s.clock.now = minutes(540);
    if (first === 'before') expect(await s.calls(1)).toBe(1);
    [s.bot.aliveAt, s.bot.awakeAt] = [minutes(540), minutes(540)];
    [s.clock.now, s.bot.aliveAt] = [minutes(549), minutes(549)];
    expect(await s.calls(1)).toBe(1);
    s.clock.now = minutes(550);
    expect(await s.calls(1)).toBe(0);
  });
});
