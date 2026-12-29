import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rewriteOf } from '../../shared/chat';
import { sendTurn } from '../../testSupport/chatTurn';
import { deterministicAcpEnvironment } from '../../testSupport/deterministicAcpHost';
import { openBotHost, SECOND_AGENT } from '../../testSupport/deterministicBotHost';
import type { TaskManagerService } from '../app/TaskManagerService';
import { beginsFresh } from './BotTurns';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const TIMEOUT = 90_000;
const MINUTE = 60_000;
const SETTINGS = { runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test' };
const RULES = /^You are \w+, one person's bot in Task Monki/u;
const SHEET = '[From Task Monki: your sheet.';

/** The main bot in a real host, with two agents that run no model and write down what they got. */
async function talk() {
  const environment = await deterministicAcpEnvironment();
  const open = async () => {
    const opened = await openBotHost(environment);
    cleanups.push(opened.close);
    return opened;
  };
  let host = await open();
  const bot = (await host.persistence.bots.bots())[0]!;
  const detail = () => host.service.getTaskDetail(bot.taskId);
  const settled = (id: string, status = 'COMPLETED') => vi.waitFor(async () => {
    const { chatMessages, runs } = await detail();
    const run = runs.find((candidate) => candidate.id === chatMessages.find((message) => message.id === id)?.runId);
    expect(run?.status).toBe(status);
    return run!;
  }, { timeout: 30_000, interval: 25 });
  const send = (text: string, origin?: Parameters<TaskManagerService['sendChatMessage']>[1]) =>
    host.service.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text, settings: SETTINGS }, origin);
  return {
    get service() { return host.service; },
    get persistence() { return host.persistence; },
    environment, bot, detail, send, settled,
    say: async (text: string) => settled((await send(`${text} [agent-test:answer]`)).id),
    wake: (notice: string) => host.service.bots!.turns.wake(bot, [`${notice} [agent-test:answer]`], []),
    /** What the agent got in each turn so far: its blocks, one after the other. */
    got: async () => (await fs.readFile(path.join(environment.root, 'runtime', 'provider.log'), 'utf8')).split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; blocks: string[] }).filter(({ event }) => event === 'turn').map(({ blocks }) => blocks),
    restart: async (between: () => Promise<unknown> = async () => undefined) => {
      await host.close();
      await between();
      host = await open();
    },
    loseSessions: () => fs.rm(path.join(environment.root, 'runtime', 'home', 'deterministic-acp-sessions'), { recursive: true })
  };
}

/** What a sheet says beside the time and what was said since. */
const lasting = (sheet: string) => sheet.replace(/^.*\n/u, '').replace(/THE LAST WORDS[\s\S]*?\n(?=The person writes)/u, '');

describe('the turns of a bot', () => {
  it('begin with the rules and the sheet, go on in the session, and hold every word after a restart, a lost session and a change of agent', async () => {
    const s = await talk();
    const first = await s.say('The first words.');
    expect(await s.got()).toEqual([[expect.stringMatching(RULES), expect.stringContaining(SHEET)]]);
    expect((await s.got())[0]![1]).toMatch(/\]\n\nThe first words\. \[agent-test:answer\]$/u);

    const second = await s.say('The second words.');
    await s.restart();
    const third = await s.say('The third words.');
    expect([second.sessionId, third.sessionId]).toEqual([first.sessionId, first.sessionId]);
    expect((await s.got()).slice(1)).toEqual([
      [expect.stringMatching(/^The second words\. .*\n\n\[From Task Monki: \d\d:\d\d\. The person writes English\.\]$/u)], [expect.stringMatching(/^The third words\./u)]
    ]);

    await s.restart(() => s.loseSessions());
    expect((await s.say('The fourth words.')).sessionId).not.toBe(first.sessionId);
    const lost = (await s.got()).at(-1)!;
    expect(lost[0]).toMatch(RULES);
    for (const words of ['first', 'second', 'third']) expect(lost[1]).toMatch(new RegExp(`Person, \\d\\d:\\d\\d:\\nThe ${words} words\\.`, 'u'));
    expect(lost[1]!.match(/^You, \d\d:\d\d:$/gmu)).toHaveLength(3);

    await s.service.updateChat({ taskId: s.bot.taskId, settings: { ...SETTINGS, runtimeId: SECOND_AGENT.id } });
    await s.settled((await s.service.sendChatMessage({ taskId: s.bot.taskId, id: randomUUID(), text: 'To the second agent. [agent-test:answer]' })).id);
    const other = (await s.got()).at(-1)!;
    expect(other[0]).toBe(lost[0]);
    expect(other[1]).toContain('The fourth words.');
    expect(lasting(other[1]!)).toContain(lasting(lost[1]!).split('\n\n')[0]);
    // Nothing of this is a turn of work: no file is compared, and no record says how much of a story an agent got.
    for (const run of (await s.detail()).runs) expect([run.mode, run.beforeGitSnapshotId, run.changes, run.handover]).toEqual(['BOT', undefined, undefined, undefined]);
  }, TIMEOUT);

  it('begin anew after a quiet hour with the same sheet, and with other rules as soon as the bot has another name, purpose or project', async () => {
    const s = await talk();
    const repository = await s.service.addRepository(s.environment.repository);
    await s.persistence.bots.save('notes', {
      id: randomUUID(), scope: 'PERSON', text: 'No tiny gray text', source: { kind: 'WRITTEN', at: '2026-12-01T10:00:00.000Z' }, state: 'ACTIVE', givenTo: 0,
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z'
    });
    const first = await s.say('The first words.');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 56 * MINUTE });
    const later = await s.say('An hour later.');
    expect(later.sessionId).not.toBe(first.sessionId);
    const [before, after] = (await s.got()).map((blocks) => blocks[1]!);
    expect(lasting(before!).split('\n\n')[0]).toBe(lasting(after!).split('\n\n')[0]);
    expect(after).toContain('n1 No tiny gray text');
    expect(after).toContain('[[project:p1]] repository. Branch main. 0 open tasks, 0 pull requests. No preview. 0 notes.');

    let last = later.sessionId;
    for (const [change, rule] of [[{ name: 'Ada' }, /^You are Ada, /u], [{ purpose: 'Watch the issues.' }, /Your purpose, in the person's words: Watch the issues\.\n/u], [{ repositoryIds: [repository.id] }, /You look after repository\. Your/u]] as const) {
      await s.service.bots!.operations.updateBot!({ botId: s.bot.id, ...change, ...('repositoryIds' in change ? { repositoryIds: [...change.repositoryIds] } : {}) } as never);
      const { sessionId } = await s.say('And now?');
      expect(sessionId).not.toBe(last);
      expect((await s.got()).at(-1)![0]).toMatch(rule);
      last = sessionId;
    }
  }, TIMEOUT);

  it('answer the person before the app wakes the bot, also after a restart and beside as many agents as may work', async () => {
    const s = await talk();
    await s.service.updateAppSettings({ concurrentAgents: 1 });
    const task = await s.service.createTask({ title: 'Work', prompt: 'Work.', repositoryId: (await s.service.addRepository(s.environment.repository)).id, runtimeId: SETTINGS.runtimeId });
    await sendTurn(s.service, { taskId: task.id, text: '[agent-test:cancel] Work until you are stopped.', settings: { ...SETTINGS, sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user' } });

    const running = await s.send('[agent-test:cancel] Think for a while.');
    await s.settled(running.id, 'RUNNING');
    const news = await s.wake('A review ended.');
    const words = await s.send('What now? [agent-test:answer]');
    expect((await s.detail()).chatMessages.filter(({ state }) => state === 'WAITING').map(({ id }) => id)).toEqual([news.id, words.id]);

    // The app closes in the middle: the person's words go out by themselves, and the news come again from the records.
    await s.restart();
    await s.settled(words.id);
    expect((await s.detail()).chatMessages.map(({ id, state }) => [id, state])).toEqual([[running.id, 'READ'], [words.id, 'READ']]);
    expect((await s.got()).at(-1)!.join('\n')).toContain('What now?');

    await s.settled((await s.wake('A review ended.')).id);
    expect((await s.got()).at(-1)!.at(-1)).toMatch(/\[From Task Monki: the app wakes you\. [\s\S]*\nA review ended\. .*\nDo what is needed\. /u);
  }, TIMEOUT);

  it('write an answer again, once and in the same session, where it came in the letters of another language', async () => {
    const s = await talk();
    // The app quotes the answer as it asks again, so the words in it make the agent answer then.
    const foreign = 'Թեստերը կանաչ են, էջը դեռ չեմ տեսել [agent-test:answer]';
    const first = await s.settled((await s.send(`How is it going? [agent-test:says:${encodeURIComponent(foreign)}]`)).id);
    const again = await vi.waitFor(async () => {
      const message = rewriteOf(first.id, (await s.detail()).chatMessages);
      expect(message?.state).toBe('READ');
      return s.settled(message!.id);
    }, { timeout: 30_000, interval: 25 });
    expect(again.sessionId).toBe(first.sessionId);
    expect((await s.got()).at(-1)).toEqual([`[From Task Monki: the person cannot read your answer "${foreign}". Write this again in English.]`]);
    // What stands in the chat afterwards is the second answer, and nothing asks for a third.
    await s.restart(() => s.loseSessions());
    expect((await s.detail()).chatMessages.filter(({ wake }) => wake?.rewrites)).toHaveLength(1);
    await s.say('And now?');
    const sheet = (await s.got()).at(-1)![1]!;
    expect(sheet).toMatch(/You, \d\d:\d\d:\nThe deterministic answer\./u);
    expect(sheet).not.toMatch(/You, \d\d:\d\d:\nԹ/u);
  }, TIMEOUT);

  it('run on as the app\'s window opens and reads the agents, right after a start', async () => {
    const s = await talk();
    // Not the default agent, which starts with the app.
    const { id } = await s.service.sendChatMessage({ taskId: s.bot.taskId, id: randomUUID(), text: '[agent-test:cancel] Think for a while.', settings: { ...SETTINGS, runtimeId: SECOND_AGENT.id } });
    await s.settled(id, 'RUNNING');
    await s.service.getAgentRuntimeCatalog();
    await s.settled(id, 'RUNNING');
    expect((await s.persistence.tasks.snapshot()).agentServers.map(({ status }) => status)).toEqual(['RUNNING']);
  }, TIMEOUT);

  it('hold nothing back after a wake that failed, and tell the bot that it may have acted already', async () => {
    const s = await talk();
    await s.say('Hello.');
    const failed = await s.service.bots!.turns.wake(s.bot, ['A task ended. [agent-test:fail]'], []);
    await s.settled(failed.id, 'FAILED');
    await s.say('Still there?');
    const again = await s.service.bots!.turns.wake(s.bot, ['A task ended. [agent-test:fail]'], []);
    await s.settled(again.id, 'FAILED');
    expect((await s.got()).map((blocks) => blocks.join('\n').includes('You may have acted on this already. Look first.'))).toEqual([false, false, false, true]);
  }, TIMEOUT);
});

describe('a session of a bot', () => {
  const NOW = '2026-12-28T20:00:00.000Z';
  const session = (minutes: number, more: Partial<Parameters<typeof beginsFresh>[0]> = {}) => ({ rules: 'rules', turns: 3, endedAt: new Date(Date.parse(NOW) - minutes * MINUTE).toISOString(), ...more });

  it.each([
    ['goes on after a short rest', session(20, { tokens: 59_000 }), false],
    ['goes on in a long talk', session(1, { tokens: 119_000 }), false],
    ['ends after a quiet hour', session(56, { tokens: 5_000 }), true],
    ['ends in a rest once it is long', session(10, { tokens: 60_000 }), true],
    ['ends before its agent shortens it', session(0, { tokens: 120_000 }), true],
    ['ends after twenty turns where its agent says no size', session(0, { turns: 20 }), true],
    ['ends with other rules', session(0, { rules: 'older rules' }), true]
  ])('%s', (_what, facts, fresh) => {
    expect(beginsFresh(facts, 'rules', NOW)).toBe(fresh);
  });
});
