import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, vi } from 'vitest';
import type { BotAct } from '../shared/bot';
import { isTurnUnderWay } from '../shared/chat';
import { makeLead } from './botRecords';
import { deterministicAcpEnvironment } from './deterministicAcpHost';
import { openBotHost, type BotHostOptions } from './deterministicBotHost';

/** One step of the test's agent. `review`: what its own reviewer says; without it, the reviewer hands it on. `ends`: a refusal ends the turn. */
export type AskedCommand = { command: string; cwd?: string; review?: 'allows' | 'refuses'; ends?: true } | { path: string };
export const commands = (...list: AskedCommand[]) => `[agent-test:commands:${encodeURIComponent(JSON.stringify(list))}]`;

const WAIT = { timeout: 30_000, interval: 25 };
const HOUR = 60 * 60_000;

/** The main bot, on and with one project, in a real host whose agents ask to run commands and run no model. */
export async function openAccessKit(cleanups: Array<() => Promise<unknown>>, options: BotHostOptions = {}) {
  const environment = await deterministicAcpEnvironment();
  const logPath = path.join(environment.root, 'runtime', 'provider.log');
  const open = async () => {
    const opened = await openBotHost(environment, options);
    cleanups.push(opened.close);
    return opened;
  };
  let host = await open();
  const main = (await host.persistence.bots.bots())[0]!;
  await host.persistence.bots.change(main.id, (bot) => ({ ...bot, state: 'ON' }));
  const repository = await host.service.addRepository(environment.repository);
  const kit = {
    environment, repository, main,
    get service() { return host.service; },
    get bots() { return host.persistence.bots; },
    get tasks() { return host.persistence.tasks; },
    get operations() { return host.service.bots!.operations; },
    bot: async () => (await host.persistence.bots.bots())[0]!,
    restart: async (between: () => Promise<unknown> = async () => undefined) => {
      await host.close();
      await between();
      host = await open();
    },
    /** What its agents ran and were refused, in order. */
    ran: async () => (await fs.readFile(logPath, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; command: string; allowed: boolean; by: string; mode: string; blocks: string[] }),
    /** A task that the bot leads, whose agent asks the person for what leaves its access. Words of the person began it, or a turn of the bot without any. */
    lead: async (title: string, { agent = 'deterministic-acp', model = 'deterministic', asked = ['words'] as string[] } = {}) => {
      const task = await host.service.createTask({
        title, prompt: title, repositoryId: repository.id, runtimeId: agent,
        agentSettings: { runtimeId: agent, model, modelProvider: 'task-monki-test', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user' }
      });
      await host.persistence.bots.save('leads', makeLead({ taskId: task.id, botId: main.id, startMessageId: randomUUID(), asked, use: { agent, access: 'ASK', by: 'DEFAULT', why: 'Your default', since: new Date().toISOString() } }));
      return task.id;
    },
    send: async (taskId: string, text: string) => (await host.service.sendChatMessage({ taskId, id: randomUUID(), text })).id,
    runs: async (taskId: string) => (await host.persistence.tasks.snapshot()).runs.filter((run) => run.chatId === taskId).sort((left, right) => left.startedAt.localeCompare(right.startedAt)),
    requests: async (taskId: string) => (await host.persistence.tasks.snapshot()).interactionRequests.filter((request) => request.taskId === taskId),
    /** The last turn of a task, once nothing works or waits in it. */
    ended: (taskId: string) => vi.waitFor(async () => {
      const [runs, { chatMessages }] = [await kit.runs(taskId), await host.persistence.tasks.snapshot()];
      expect(runs.length > 0 && runs.every(({ status }) => !isTurnUnderWay(status))).toBe(true);
      expect(chatMessages.filter((message) => message.chatId === taskId && message.state === 'WAITING' && !message.held)).toEqual([]);
      return runs.at(-1)!;
    }, WAIT),
    /** The request that waits for the person. */
    asks: (taskId: string) => vi.waitFor(async () => {
      const request = (await kit.requests(taskId)).find(({ status }) => status === 'PENDING');
      expect(request).toBeDefined();
      return request!;
    }, WAIT),
    /** The person's press on the card, for these acts and so long. */
    allow: async (acts: BotAct[] = ['APPROVE'], ms = HOUR, repositoryIds = [repository.id]) => {
      await kit.operations.askForAway!({ botId: main.id });
      const [asked] = await host.persistence.bots.list('permissions', { state: 'ASKED' });
      await kit.operations.giveBotPermission!({ id: asked!.id, acts, repositoryIds, endsAt: new Date(Date.now() + ms).toISOString() });
      return asked!.id;
    },
    log: async (kind: string) => (await host.persistence.bots.logPage(main.id)).filter((row) => row.kind === kind).reverse(),
    until: (check: () => Promise<void>) => vi.waitFor(check, WAIT)
  };
  return kit;
}
