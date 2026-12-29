import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, vi } from 'vitest';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import type { BotToolInputs, BotToolName } from '../core/bot/BotToolContract';
import type { Bot } from '../shared/bot';
import { isTurnUnderWay } from '../shared/chat';
import { deterministicAcpEnvironment } from './deterministicAcpHost';
import { openBotHost, type BotHostOptions } from './deterministicBotHost';

export interface ToolRequest { name: string; arguments: unknown; id?: string }
/** One call of a tool, whose input is checked as the test is built. */
export const calls = <K extends BotToolName>(name: K, input: BotToolInputs[K], id?: string): ToolRequest => ({ name, arguments: input, ...(id ? { id } : {}) });
/** Words with which the agent of a bot makes these calls. The agent of a task only reads them. */
export const agentCalls = (requests: readonly ToolRequest[]) => `[agent-test:calls:${encodeURIComponent(JSON.stringify(requests)).replace(/\)/gu, '%29')}]`;

const SETTINGS = { runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test' };
const WAIT = { timeout: 30_000, interval: 25 };

/** The main bot, on and with one project, in a real host whose agents run no model. Its agent calls the tools that a test names. */
export async function openToolKit(cleanups: Array<() => Promise<unknown>>, options: BotHostOptions = {}) {
  const environment = await deterministicAcpEnvironment();
  const open = async () => {
    const opened = await openBotHost(environment, options);
    cleanups.push(opened.close);
    return opened;
  };
  let host = await open();
  const main = (await host.persistence.bots.bots())[0]!;
  await host.persistence.bots.change(main.id, (bot) => ({ ...bot, state: 'ON', language: 'en' }));
  const repository = await host.service.addRepository(environment.repository);
  const log = async () => (await fs.readFile(path.join(environment.root, 'runtime', 'provider.log'), 'utf8')).split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; blocks: string[]; name: string; input: unknown; text: string });
  const settled = (taskId: string, messageId: string) => vi.waitFor(async () => {
    const { chatMessages, runs } = await host.service.getTaskDetail(taskId);
    const run = runs.find(({ id }) => id === chatMessages.find((message) => message.id === messageId)?.runId);
    expect(run && !isTurnUnderWay(run.status)).toBe(true);
    return run!;
  }, WAIT);
  const kit = {
    environment, repository, main, log, settled, SETTINGS, WAIT,
    get service(): TaskManagerService { return host.service; },
    get stores() { return host.persistence; },
    get bots() { return host.persistence.bots; },
    get tasks() { return host.persistence.tasks; },
    bot: async (id = main.id): Promise<Bot> => (await host.persistence.bots.bots()).find((bot) => bot.id === id)!,
    restart: async (between: () => Promise<unknown> = async () => undefined) => {
      await host.close();
      await between();
      host = await open();
    },
    /** The person writes to a bot, whose agent then calls these tools. Answers with what each of them said, and the turn. */
    ask: async (words: string, requests: readonly ToolRequest[], bot: Pick<Bot, 'taskId'> = main) => {
      const before = (await log().catch(() => [])).length;
      const { id } = await host.service.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text: `${words} ${agentCalls(requests)}`, settings: SETTINGS });
      const run = await settled(bot.taskId, id);
      return { run, said: (await log()).slice(before).filter(({ event }) => event === 'tool').map(({ text }) => text) };
    },
    /** The app wakes the bot, whose agent then calls these tools. */
    wake: async (notice: string, requests: readonly ToolRequest[], bot: Pick<Bot, 'taskId'> = main) => {
      const before = (await log().catch(() => [])).length;
      const { id } = await host.service.bots!.turns.wake(bot, [`${notice} ${agentCalls(requests)}`], []);
      const run = await settled(bot.taskId, id);
      return { run, said: (await log()).slice(before).filter(({ event }) => event === 'tool').map(({ text }) => text) };
    },
    /** A task that the bot leads, started with a tool, once its agent is done with `brief`. */
    led: async (title: string, brief = 'Do it. [agent-test:complete]', more: Partial<BotToolInputs['start_task']> = {}) => {
      const { said: [answer] } = await kit.ask(more.use?.quote ? `${more.use.quote}.` : 'Do this.', [calls('start_task', { project: 'repository', title, brief, kind: 'Logic', ...more })]);
      expect(answer).toMatch(/started\.|waits until/u);
      const task = (await host.persistence.tasks.snapshot()).tasks.find((candidate) => candidate.title === title)!;
      const lead = () => host.persistence.bots.get('leads', task.id).then((found) => found!);
      return { task, lead, ref: /\[\[task:(t\d+)\]\]/u.exec(answer!)![1]!, first: () => lead().then(({ startMessageId }) => settled(task.id, startMessageId)) };
    }
  };
  return kit;
}
