import { randomUUID } from 'node:crypto';
import { onTestFinished, vi } from 'vitest';
import type { Bot, BotLead } from '../shared/bot';
import type { ChatMessage } from '../shared/chat';
import type { RunRecord, Task } from '../shared/contracts';
import { APP_CLOSED_REASON, APP_CRASHED_REASON } from '../shared/turnFailure';
import { makeLead } from './botRecords';
import type { DesktopGitHostMain } from './desktopGitHub';
import { createTaskMonkiScenario, type TaskMonkiScenario } from './taskMonkiScenario';

const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** A Monday, so a week and a workday begin with it. */
const BEGIN = '2027-01-04T19:31:00.000Z';
const SETTINGS = { runtimeId: 'codex', model: 'scenario-model', modelProvider: 'openai', reasoningEffort: 'low' as const };
const ACCESS = { sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user' } as const;
/** Works on tasks, beside the agent that also reviews and speaks for the bot. */
export const OTHER_AGENT = { agent: 'antigravity-acp', access: 'ASK', by: 'BOT', why: 'Quick', since: BEGIN } as const;
/** The person's default had the task before it, so nothing says who takes it over. */
export const NOBODY_ELSE = { use: OTHER_AGENT, before: [{ ...OTHER_AGENT, agent: 'codex' }] };
export const PASSED = `Read it.\n\`\`\`json\n${JSON.stringify({ schemaVersion: 'agent-review/v1', verdict: 'PASSED', summary: 'Nothing is open.', findings: [] })}\n\`\`\``;

export interface PullReading {
  status?: 'OPEN_READY' | 'MERGED' | 'CLOSED_UNMERGED';
  checks: 'PENDING' | 'PASSING' | 'FAILING' | 'CANCELED' | 'NO_CHECKS';
  failing?: string[];
  head?: string;
  mergedBy?: string;
  decision?: 'CHANGES_REQUESTED';
}

/**
 * Asks again until the check holds. Each try takes a millisecond of the clock, so what comes after something is also later.
 * `vi.waitFor` takes its whole interval each time, and a slow computer would move the clock by seconds.
 */
async function until<T>(check: () => Promise<T>): Promise<T> {
  for (const end = performance.now() + 30_000; ;) {
    vi.setSystemTime(Date.now() + 1);
    try {
      return await check();
    } catch (error) {
      if (performance.now() > end) throw error;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  }
}

/**
 * The main bot at work in a whole host: the real service, stores and Git, an agent that does what the test says, and
 * a clock that the test moves. Nothing waits in it: a test asks the watch to look.
 */
export async function ledWork(options: { bot?: Partial<Bot>; gitHosts?: DesktopGitHostMain } = {}) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(BEGIN) });
  const s: TaskMonkiScenario = await createTaskMonkiScenario({ name: 'task-monki-led-work', bots: true, tasksOnlyAgent: true, ...(options.gitHosts ? { gitHosts: options.gitHosts } : {}) });
  onTestFinished(async () => {
    // What still works ends at the time that it began in: this clock is ahead of the real one.
    await s.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const { service, store, persistence, agent } = s;
  const { bots } = persistence;
  await service.bots!.start();
  const main = (await bots.bots())[0]!;
  await service.updateChat({ taskId: main.taskId, settings: SETTINGS });
  const turnOn = (change: Partial<Bot> = {}) => bots.change(main.id, (bot) => ({ ...bot, state: 'ON', language: 'en', ...options.bot, ...change }));
  await turnOn();
  let pulls = 40;

  const runsOf = async (taskId: string) => (await store.snapshot()).runs.filter((run) => run.taskId === taskId).sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  const runOf = async (taskId: string) => (await runsOf(taskId)).filter(({ chatId }) => chatId === taskId).at(-1);
  const messagesOf = (taskId: string) => store.listChatMessages(taskId);
  /** The turn that read this message, once its agent works. */
  const working = (message: Pick<ChatMessage, 'id' | 'taskId'>): Promise<RunRecord> => until(async () => {
    const { runId } = (await messagesOf(message.taskId)).find(({ id }) => id === message.id) ?? {};
    const run = (await runsOf(message.taskId)).find(({ id }) => id === runId);
    if (run?.status !== 'RUNNING') throw new Error(`Its turn is ${run?.status ?? 'not there'}.`);
    return run;
  });
  /** The agent of a task is at work, once its next turn began. */
  const works = (taskId: string) => until(async () => {
    const run = await runOf(taskId);
    if (run?.status !== 'RUNNING') throw new Error(`Its turn is ${run?.status ?? 'not there'}.`);
  });
  /** The app read what the turn left. */
  const settled = async (runId: string): Promise<void> => {
    await until(async () => {
      const run = (await store.snapshot()).runs.find(({ id }) => id === runId)!;
      if (!run.endedAt || (run.mode !== 'BOT' && run.status === 'COMPLETED' && !run.afterGitSnapshotId)) throw new Error('Its evidence is not there.');
    });
  };
  const watch = service.bots!.watch;

  return {
    ...s, s, bots, works, watch, turnOn, runsOf, runOf, messagesOf, working, settled,
    bot: async () => (await bots.bots())[0]!,
    chatId: main.taskId,
    leadOf: async (taskId: string) => (await bots.get('leads', taskId))!,
    /** Lets time pass, and looks once more. The chats look at their own clock too. */
    pass: async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      await (s.service as unknown as { chats: { goOnNow(): Promise<void> } }).chats.goOnNow();
      await watch.look();
    },
    /** So much time in which the computer is awake: the clock of the app looks again and again. One jump of `pass` over ten minutes is a sleep. */
    awake: async function (ms: number) {
      for (let left = ms; left > 0; left -= 5 * MINUTE) await this.pass(Math.min(left, 5 * MINUTE));
    },
    /** A task that the bot leads, whose agent works on the brief. */
    lead: async (title: string, change: Partial<BotLead> = {}): Promise<{ task: Task; run: RunRecord }> => {
      const { agent } = change.use ?? {};
      const task = await s.createTask({ title, prompt: title, ...(agent ? { runtimeId: agent, agentSettings: { ...ACCESS, runtimeId: agent } } : {}) });
      const lead = makeLead({ taskId: task.id, botId: main.id, brief: `${title}.`, startMessageId: randomUUID(), use: { agent: 'codex', access: 'ASK', by: 'DEFAULT', why: 'Your default', since: new Date().toISOString() }, asked: [randomUUID()], ...change });
      const at = new Date().toISOString();
      await bots.save('leads', { ...lead, createdAt: at, updatedAt: at });
      const message = await service.sendChatMessage({ taskId: task.id, id: lead.startMessageId, text: lead.brief }, { fromBot: { botId: main.id, name: 'Monki', noteIds: [] } });
      return { task, run: await working(message) };
    },
    /** A task of the bot that waits for another one. */
    planned: async (title: string, afterTaskId: string): Promise<Task> => {
      const task = await s.createTask({ title, prompt: title });
      const at = new Date().toISOString();
      await bots.save('leads', makeLead({ taskId: task.id, botId: main.id, brief: `${title}.`, startMessageId: randomUUID(), afterTaskId, createdAt: at, updatedAt: at }));
      return task;
    },
    /** The agent of a task has a question. */
    asks: async (taskId: string, question: string, answers: string[]): Promise<string> => {
      const run = (await runOf(taskId))!;
      const server = await persistence.agentRuntime.createAgentServer({ runtimeId: 'codex', runtimeKind: 'APP_SERVER', transport: 'STDIO', executable: 'codex', argv: ['codex'] });
      await s.taskRuntime.updateRun(run.id, { serverInstanceId: server.id }, `led-work-server:${run.id}`);
      const requestRawMessage = await persistence.agentRuntime.appendProtocolMessage(server.id, 'INBOUND', '{"method":"ask","id":1}');
      const { id } = await s.taskRuntime.createInteractionRequest({
        runtimeId: run.runtimeId, serverInstanceId: server.id, requestRawMessage, providerRequestId: randomUUID(), taskId, iterationId: run.iterationId, runId: run.id, sessionId: run.sessionId,
        providerTurnId: run.providerTurnId, type: 'USER_INPUT', allowedActions: ['ANSWER'], policyWarnings: [],
        request: { questions: [{ id: 'q', header: 'Question', question, isOther: true, isSecret: false, options: answers.map((label) => ({ label, description: label })) }] }
      }, `led-work-asks:${randomUUID()}`);
      return id;
    },
    /** The agent ends its turn well. `file`: what it changed. */
    finish: async (taskId: string, { file = 'export.ts', words = 'Done.' }: { file?: string | null; words?: string } = {}) => {
      const run = (await runOf(taskId))!;
      if (file) await s.editWorktree(taskId, file);
      await s.completeRun(run.id, words);
      await settled(run.id);
    },
    fail: async (taskId: string, reason: string, status: 'FAILED' | 'LOST' = 'FAILED') => {
      const run = (await runOf(taskId))!;
      await s.transitionRun(run.id, { status: 'FAILED', terminalReason: reason });
      s.events.emit({ type: 'run.terminal', taskId, runId: run.id, payload: { status }, at: new Date().toISOString() });
      await settled(run.id);
    },
    /** The app ends during the last turn of a task, its review's too, and starts again. What a start does with the records of both kinds of end is tested where it is done (`AgentOrchestrator`). */
    appEnds: async (taskId: string, how: 'QUIT' | 'CRASH') => {
      const run = (await runsOf(taskId)).at(-1)!;
      const server = await persistence.agentRuntime.createAgentServer({ runtimeId: run.runtimeId, runtimeKind: 'APP_SERVER', transport: 'STDIO', executable: 'codex', argv: ['codex'] });
      const at = new Date().toISOString();
      await persistence.agentRuntime.updateAgentServer(server.id, how === 'QUIT' ? { status: 'EXITED', exitedAt: at } : { status: 'LOST', disconnectedAt: at, exitedAt: at, exitReason: APP_CRASHED_REASON });
      await s.transitionRun(run.id, { status: 'FAILED', terminalReason: APP_CLOSED_REASON });
      s.events.emit({ type: 'run.terminal', taskId, runId: run.id, payload: { status: 'FAILED' }, at });
      await settled(run.id);
    },
    /** Its next review finds nothing. */
    reviewPasses: () => { agent.nextRuntimeTurnResult = { output: PASSED }; },
    /** Resolves once a review of the task came to its end. */
    reviewed: (taskId: string) => until(async () => {
      await watch.settled();
      const review = (await runsOf(taskId)).filter(({ mode }) => mode === 'REVIEW').at(-1);
      if (!review?.endedAt || !review.afterGitSnapshotId) throw new Error('No review ended.');
    }),
    /** What the Git host says of the task's pull request now. */
    pull: async (taskId: string, reading: PullReading, number = ++pulls) => {
      const run = (await runOf(taskId))!;
      const { status = 'OPEN_READY', checks, failing = [], head = 'a'.repeat(40), mergedBy, decision } = reading;
      const owner = { taskId, iterationId: run.iterationId, worktreeId: run.worktreeId };
      const of = { ...owner, pullRequestNumber: number, headSha: head };
      await store.recordPullRequestSync({
        pullRequest: {
          ...owner, number, url: `https://github.com/example/repo/pull/${number}`, status, state: status === 'MERGED' ? 'MERGED' : status === 'OPEN_READY' ? 'OPEN' : 'CLOSED', isDraft: false,
          headRefName: 'codex/work', headRefOid: head, baseRefName: 'main', title: 'Work', ...(status === 'MERGED' ? { mergedAt: new Date().toISOString() } : {}), ...(mergedBy ? { mergedBy } : {})
        },
        ci: {
          ...of, status: checks, requiredStatus: 'UNKNOWN', totalCount: failing.length + 1, pendingCount: checks === 'PENDING' ? 1 : 0, passingCount: checks === 'PENDING' ? 0 : 1, failingCount: failing.length,
          skippedCount: 0, canceledCount: 0, checkDetails: failing.map((name) => ({ name, status: 'failed' as const }))
        },
        reviews: { ...of, status: decision ?? 'NOT_REQUESTED', ...(decision ? { reviewDecision: decision } : {}) },
        merge: { ...of, status: status === 'MERGED' ? 'MERGED' : 'MERGEABLE' }
      });
      s.events.emit({ type: 'github.updated', taskId, payload: {}, at: new Date().toISOString() });
      return number;
    },
    /** The person writes to the bot. */
    say: (text: string) => service.sendChatMessage({ taskId: main.taskId, id: randomUUID(), text }),
    wakes: async () => (await messagesOf(main.taskId)).filter(({ wake }) => wake).sort((left, right) => left.order - right.order),
    /** The bot hears all that is new until now. */
    hearAll: async function () {
      const heard: string[] = [];
      for (let quiet = 0; quiet < 2;) {
        vi.setSystemTime(Date.now() + MINUTE);
        await watch.settled();
        quiet = (await bots.bots())[0]!.wake ? 0 : quiet + 1;
        if (!quiet) heard.push(...await this.hears());
      }
      return heard;
    },
    /** The bot reads its wake and ends the turn without a word. */
    hears: async (ends: 'COMPLETED' | 'FAILED' = 'COMPLETED') => {
      const wake = (await messagesOf(main.taskId)).filter((message) => message.wake).sort((left, right) => left.order - right.order).at(-1)!;
      const run = await working(wake);
      if (ends === 'COMPLETED') await s.completeRun(run.id, '');
      else {
        await s.transitionRun(run.id, { status: 'FAILED', terminalReason: 'It broke.' });
        s.events.emit({ type: 'run.terminal', taskId: main.taskId, runId: run.id, payload: { status: 'FAILED' }, at: new Date().toISOString() });
      }
      await settled(run.id);
      await watch.look();
      return wake.wake!.notices;
    }
  };
}
export type LedWork = Awaited<ReturnType<typeof ledWork>>;
