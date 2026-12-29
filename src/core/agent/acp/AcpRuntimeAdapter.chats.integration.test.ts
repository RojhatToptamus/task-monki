import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEFT_RUNNING } from '../../../shared/agent';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import { turnFailure } from '../../../shared/turnFailure';
import { sendTurn, settledMessage, sideChatFilesLookedAt } from '../../../testSupport/chatTurn';
import { deterministicAcpEnvironment, deterministicAcpRuntimes, type DeterministicAcpEnvironment } from '../../../testSupport/deterministicAcpHost';
import { deterministicAcpProfile, deterministicAcpSource } from '../../../dev/deterministicAcpRuntime';
import { systemConnectionId } from '../../../shared/connections';
import { openTestPersistence, taskManagerPersistenceOptions } from '../../../testSupport/persistenceFixture';
import { TaskManagerService } from '../../app/TaskManagerService';
import { AppEventBus } from '../../runner/AppEventBus';
import { CLAUDE_AGENT_ACP_PROFILE, GROK_ACP_PROFILE, OPENCODE_ACP_PROFILE, type AcpRuntimeProfile } from './AcpRuntimeProfiles';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SETTINGS: AgentExecutionSettings = {
  runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test',
  sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user'
};
const TIMEOUT = 60_000;
/** Another agent beside the first one. */
const SECOND = { ...deterministicAcpProfile('').descriptor, id: 'second-acp', displayName: 'Second test runtime' };

interface LogEntry {
  event: string;
  method?: string;
  meta?: Record<string, unknown>;
  mode?: string;
  model?: string;
  blocks?: string[];
}

/** The app on the environment's profile, opened as often as a test starts it. */
async function openHost(environment: DeterministicAcpEnvironment, profile: Partial<AcpRuntimeProfile> = {}, { second = false } = {}) {
  const persistence = await openTestPersistence(path.join(environment.root, 'profile'));
  const events = new AppEventBus();
  const service = new TaskManagerService(persistence.tasks, environment.repository, events, {
    ...taskManagerPersistenceOptions(persistence),
    worktreeRoot: path.join(environment.root, 'worktrees'),
    agentRuntimeAdapters: [
      ...await deterministicAcpRuntimes(environment, { persistence, events }, profile),
      ...second ? await deterministicAcpRuntimes(environment, { persistence, events }, { descriptor: SECOND }) : []
    ],
    codexPath: path.join(environment.root, 'codex-not-available')
  });
  let closed: Promise<void> | undefined;
  const close = () => closed ??= service.shutdown().then(() => persistence.close());
  await service.init();
  return { service, close };
}

/** A task of the app on a real ACP process that runs no model, which takes `profile` from a product's agent. */
async function chatHost(profile: Partial<AcpRuntimeProfile> = {}, options: { second?: boolean; reviews?: true; quota?: number } = {}) {
  const environment = await deterministicAcpEnvironment();
  const { reviews, quota } = options;
  if (reviews || quota !== undefined) await fs.writeFile(environment.providerScriptPath, deterministicAcpSource(environment.root, path.join(environment.root, 'runtime', 'provider.log'), { ...(reviews ? { reviews } : {}), ...(quota === undefined ? {} : { quota }) }), { mode: 0o600 });
  const { service, close } = await openHost(environment, profile, options);
  cleanups.push(close);
  const repositoryId = (await service.addRepository(environment.repository)).id;
  const task = await service.createTask({ title: 'A chat', prompt: 'Talk.', repositoryId, runtimeId: 'deterministic-acp', agentSettings: SETTINGS });
  const detail = () => service.getTaskDetail(task.id);
  const ended = (runId: string) => vi.waitFor(async () => {
    const run = (await detail()).runs.find((candidate) => candidate.id === runId)!;
    expect(run.status).toBe('COMPLETED');
    return run;
  }, { timeout: 30_000, interval: 25 });
  const log = async () => (await fs.readFile(path.join(environment.root, 'runtime', 'provider.log'), 'utf8'))
    .split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
  return {
    environment, close, service, task, detail, ended, log,
    turn: (text: string) => sendTurn(service, { taskId: task.id, text }),
    ask: async (chatId: string, text: string) => {
      const sent = await service.sendSideChatMessage({ taskId: task.id, chatId, side: 'SIDE', id: randomUUID(), text });
      const message = await settledMessage(service, task.id, sent.id);
      expect(message.detail).toBeUndefined();
      return (await detail()).runs.find((run) => run.id === message.runId)!;
    },
    session: async (id: string) => (await detail()).agentSessions.find((session) => session.id === id)!,
    /** The text blocks of each prompt, in order. */
    prompts: async () => (await log()).filter((entry) => entry.event === 'turn').map((entry) => entry.blocks),
    received: async (method: string) => (await log()).filter((entry) => entry.event === 'received' && entry.method === method)
  };
}

describe('a chat with an ACP agent', () => {
  it.each([
    ['Claude', CLAUDE_AGENT_ACP_PROFILE, (rules: string) => ({ systemPrompt: { append: rules } })],
    ['Grok', GROK_ACP_PROFILE, (rules: string) => ({ rules })]
  ])('gives %s the standing rules in its own place for them, and only the words in each turn', async (_agent, { standingRulesMeta }, place) => {
    const s = await chatHost({ standingRulesMeta });
    const words = ['[agent-test:answer] What is here?', '[agent-test:answer] And why?'];
    const first = await s.turn(words[0]!);
    await s.ended(first.id);
    await s.ended((await s.turn(words[1]!)).id);
    const { standingRules } = await s.session(first.sessionId);
    expect(standingRules).toContain('Do not commit');
    expect((await s.received('session/new')).map((entry) => entry.meta)).toEqual([place(standingRules!)]);
    expect(await s.prompts()).toEqual(words.map((text) => [text]));
  }, TIMEOUT);

  it('gives another agent the standing rules as a block before the first words of a session, and never again in it', async () => {
    const s = await chatHost();
    const first = await s.turn('[agent-test:answer] What is here?');
    await s.ended(first.id);
    await s.ended((await s.turn('[agent-test:answer] And why?')).id);
    await s.service.updateChat({ taskId: s.task.id, fresh: true });
    const anew = await s.turn('[agent-test:answer] From the start?');
    await s.ended(anew.id);
    const prompts = await s.prompts();
    expect(prompts[0]).toEqual([(await s.session(first.sessionId)).standingRules, '[agent-test:answer] What is here?']);
    expect(prompts[1]).toEqual(['[agent-test:answer] And why?']);
    expect(prompts[2]![0]).toBe((await s.session(anew.sessionId)).standingRules);
    expect((await s.received('session/new')).map((entry) => entry.meta)).toEqual([undefined, undefined]);
  }, TIMEOUT);

  it('ends a turn whose agent died, holds what waited behind it, and goes on with the person\'s next word', async () => {
    const s = await chatHost();
    const run = await s.turn('[agent-test:crash] Begin.');
    const behind = await s.service.sendChatMessage({ taskId: s.task.id, id: randomUUID(), text: '[agent-test:answer] And this.', delivery: 'AFTER_TURN' });
    await vi.waitFor(async () => {
      const { runs, chatMessages } = await s.detail();
      const ended = runs.find((candidate) => candidate.id === run.id)!;
      expect(ended).toMatchObject({ status: 'FAILED', terminalReason: 'The agent stopped unexpectedly.' });
      expect(turnFailure(ended)?.cause).toBe('AGENT_CLOSED');
      expect(chatMessages.find((message) => message.id === behind.id)).toMatchObject({ state: 'WAITING', held: true });
    }, { timeout: 10_000, interval: 25 });
    const next = await s.turn('[agent-test:answer] Go on.');
    expect((await s.ended(next.id)).status).toBe('COMPLETED');
    expect((await s.detail()).chatMessages.find((message) => message.id === behind.id)).toMatchObject({ state: 'WAITING', held: true });
  }, TIMEOUT);

  it('names the person where they end its program, also in the chats that the same program ran', async () => {
    const s = await chatHost();
    const { repositoryId } = (await s.detail()).task;
    const other = await s.service.createTask({ title: 'Another chat', prompt: 'Talk.', repositoryId, runtimeId: 'deterministic-acp', agentSettings: SETTINGS });
    const here = await s.turn('[agent-test:cancel] Work until I stop you.');
    const elsewhere = await sendTurn(s.service, { taskId: other.id, text: '[agent-test:cancel] And you too.' });
    await vi.waitFor(async () => expect(await s.service.countChatsEndingWith({ taskId: s.task.id })).toBe(1), { timeout: 30_000, interval: 25 });
    await s.service.stopChat({ taskId: s.task.id, force: true });
    const failure = async (taskId: string, id: string) => turnFailure((await s.service.getTaskDetail(taskId)).runs.find((run) => run.id === id)!)?.cause;
    await vi.waitFor(async () => expect([await failure(s.task.id, here.id), await failure(other.id, elsewhere.id)]).toEqual(['STOPPED', 'ENDED_ELSEWHERE']), { timeout: 30_000, interval: 25 });
    expect(await s.service.countChatsEndingWith({ taskId: s.task.id })).toBe(0);
  }, TIMEOUT);

  it('ends a turn that the agent starts by itself after its last one, before it changes a file', async () => {
    const s = await chatHost({ cancelEndsOwnTurn: true });
    const run = await s.ended((await s.turn('[agent-test:own-turn] Begin.')).id);
    await vi.waitFor(async () => expect(await s.received('session/cancel')).toHaveLength(1), { timeout: 10_000, interval: 25 });
    await new Promise((resolve) => setTimeout(resolve, 1_800));
    expect((await s.log()).filter((entry) => entry.event === 'own-turn-wrote')).toEqual([]);
    expect((await s.detail()).runs.find((candidate) => candidate.id === run.id)).toMatchObject({ status: 'COMPLETED' });
    // The chat goes on as usual.
    await s.ended((await s.turn('[agent-test:answer] Go on.')).id);
  }, TIMEOUT);

  describe('with a mode in which a second model checks each action', () => {
    const REVIEWED: AgentExecutionSettings = { ...SETTINGS, approvalsReviewer: 'auto_review' };
    const reviewed = () => chatHost({ askingModeId: 'default', reviewingModeId: 'auto' }, { reviews: true });
    const turns = async (s: Awaited<ReturnType<typeof reviewed>>) => (await s.log()).filter((entry) => entry.event === 'turn').map((entry) => [entry.model, entry.mode]);

    it('runs in it where the person chose it, asks the person what it leaves open, and leaves it with the choice', async () => {
      const s = await reviewed();
      await s.service.updateChat({ taskId: s.task.id, settings: REVIEWED });
      await s.ended((await s.turn('[agent-test:answer] Begin.')).id);
      // The agent asks by itself: no access but Full access answers for the person.
      const asking = await s.turn('[agent-test:approval] Write it.');
      await vi.waitFor(async () => expect((await s.detail()).interactionRequests.filter((request) => request.runId === asking.id && request.status === 'PENDING')).toHaveLength(1), { timeout: 10_000, interval: 25 });
      await s.service.stopChat({ taskId: s.task.id });
      await vi.waitFor(async () => expect((await s.detail()).runs.find((run) => run.id === asking.id)!.status).toBe('INTERRUPTED'), { timeout: 10_000, interval: 25 });
      await s.service.updateChat({ taskId: s.task.id, settings: SETTINGS });
      await s.ended((await s.turn('[agent-test:answer] Now ask me.')).id);
      expect(await turns(s)).toEqual([['deterministic', 'auto'], ['deterministic', 'auto'], ['deterministic', 'default']]);
    }, TIMEOUT);

    it('starts nothing with a model that lacks it, never in a mode that allows more, and goes on with another access', async () => {
      const s = await reviewed();
      const quick = { ...REVIEWED, model: 'deterministic-quick' };
      await s.service.discoverAgentRuntimeModels('deterministic-acp');
      await s.ended((await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Before.', settings: REVIEWED })).id);
      await expect(sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Begin.', settings: quick }))
        .rejects.toThrow('Deterministic quick does not offer Approve for me, so this turn did not start.');
      // The session asks again, and its program and the chat go on.
      expect((await s.received('session/set_config_option')).flatMap((entry) => entry.mode ?? []).at(-1)).toBe('default');
      await s.ended((await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Ask me then.', settings: SETTINGS })).id);
      expect(await turns(s)).toEqual([['deterministic', 'auto'], ['deterministic', 'default']]);
    }, TIMEOUT);

    it('names each model that lacks it before any work starts', async () => {
      const s = await reviewed();
      await s.service.discoverAgentRuntimeModels('deterministic-acp');
      const { models } = await s.service.getAgentRuntimeCatalog();
      expect(models.map((model) => [model.model, model.unavailablePresetIds])).toEqual([['deterministic', undefined], ['deterministic-quick', ['approve-for-me']]]);
    }, TIMEOUT);
  });
  it('records that Claude shortened its memory as that, and not as a thought', async () => {
    const s = await chatHost({ shortensMemory: CLAUDE_AGENT_ACP_PROFILE.shortensMemory });
    await s.ended((await s.turn('[agent-test:answer] Begin.')).id);
    const run = await s.ended((await s.turn('/compact')).id);
    expect((await s.detail()).agentItems.filter((item) => item.runId === run.id).map((item) => [item.type, item.status])).toEqual([['CONTEXT_COMPACTION', 'COMPLETED']]);
  }, TIMEOUT);

  it('goes on in the same session with another model, also after a restart, and back', async () => {
    const s = await chatHost();
    const quick = { ...SETTINGS, model: 'deterministic-quick', reasoningEffort: 'low' };
    const first = await s.ended((await s.turn('[agent-test:answer] Begin.')).id);
    const second = await s.ended((await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Quicker.', settings: quick })).id);
    await s.close();
    const { service, close } = await openHost(s.environment);
    cleanups.push(close);
    const third = await sendTurn(service, { taskId: s.task.id, text: '[agent-test:answer] Still quick.' });
    const run = async (id: string) => (await service.getTaskDetail(s.task.id)).runs.find((candidate) => candidate.id === id)!;
    await vi.waitFor(async () => expect((await run(third.id)).status).toBe('COMPLETED'), { timeout: 10_000, interval: 25 });
    const fourth = await sendTurn(service, { taskId: s.task.id, text: '[agent-test:answer] And back.', settings: SETTINGS });
    await vi.waitFor(async () => expect((await run(fourth.id)).status).toBe('COMPLETED'), { timeout: 10_000, interval: 25 });
    expect(new Set([first, second, third, fourth].map((turn) => turn.sessionId)).size).toBe(1);
    expect((await s.log()).filter((entry) => entry.event === 'turn').map((entry) => entry.model))
      .toEqual(['deterministic', 'deterministic-quick', 'deterministic-quick', 'deterministic']);
  }, TIMEOUT);

  it('takes no effort of the model before to one that lacks it', async () => {
    const s = await chatHost();
    await s.ended((await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Begin.', settings: { ...SETTINGS, reasoningEffort: 'high' } })).id);
    const { reasoningEffort: _none, ...quick } = { ...SETTINGS, model: 'deterministic-quick', reasoningEffort: undefined };
    expect((await s.ended((await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] Quicker.', settings: quick })).id)).status).toBe('COMPLETED');
  }, TIMEOUT);

  it('says how much of its limit an agent used, once its models were read, and when a limit ends that stopped a turn', async () => {
    const s = await chatHost({}, { quota: 94 });
    const usage = async () => (await s.service.getConnectionCatalog()).find((catalog) => catalog.connectionId === systemConnectionId('deterministic-acp'))?.usage;
    expect(await usage()).toBeUndefined();
    await s.service.discoverAgentRuntimeModels('deterministic-acp');
    expect(await usage()).toEqual([{ usedPercent: 94, resetsAt: expect.any(String), minutes: 300 }]);
    const run = await s.turn('[agent-test:limit-for:1800] Begin.');
    await vi.waitFor(async () => expect((await s.detail()).runs.find((candidate) => candidate.id === run.id)!.status).toBe('FAILED'), { timeout: 10_000, interval: 25 });
    const failure = turnFailure((await s.detail()).runs.find((candidate) => candidate.id === run.id)!);
    expect(failure).toMatchObject({ cause: 'LIMIT', detail: "You've hit your session limit." });
    expect(Date.parse(failure!.until!) - Date.now()).toBeGreaterThan(29 * 60_000);
    // The person lets it go on then.
    await s.service.updateChat({ taskId: s.task.id, goesOn: true });
    expect((await s.detail()).chats[0]!.goesOn).toEqual({ at: failure!.until, runId: run.id });
    expect((await s.service.listChats({}))[0]).toMatchObject({ state: 'WAITING' });
  }, TIMEOUT);

  // No message says when such a command ends, so its process is asked as the turn ends.
  it('knows a command that goes on after its turn from one that ended in it', async () => {
    const s = await chatHost({ backgroundCommand: OPENCODE_ACP_PROFILE.backgroundCommand });
    const left = async (text: string) => {
      const run = await s.ended((await s.turn(text)).id);
      return (await s.detail()).agentItems.filter((item) => item.runId === run.id && item.type === 'COMMAND_EXECUTION').map((item) => (item.payload as Record<string, unknown>)[LEFT_RUNNING]);
    };
    expect(await left('[agent-test:leaves-command] Build it.')).toEqual([true]);
    expect(await left('[agent-test:awaits-command] Build it, and wait.')).toEqual([undefined]);
  }, TIMEOUT);

  // Such a chat can read in the person's own folder, and nothing compares it afterwards.
  it('starts every session of an agent with what its profile sets, beside what a session that only reads leaves out', async () => {
    const { claudeCodeOptions, readOnlyTurnPolicy } = CLAUDE_AGENT_ACP_PROFILE;
    const s = await chatHost({ claudeCodeOptions, readOnlyTurnPolicy: { ...readOnlyTurnPolicy as Extract<AcpRuntimeProfile['readOnlyTurnPolicy'], { kind: 'SESSION_MODE' }>, modeId: 'read-only' } });
    await s.ended((await s.ask(randomUUID(), '[agent-test:answer] What is here?')).id);
    await s.ended((await s.turn('[agent-test:answer] Work on it.')).id);
    const disallowedTools = ['Monitor', 'ScheduleWakeup', 'Workflow'];
    const [reading, working] = (await s.received('session/new')).map((entry) => entry.meta);
    expect(reading).toMatchObject({ claudeCode: { options: { disallowedTools: expect.arrayContaining(disallowedTools), settingSources: ['user'] } } });
    expect(working).toEqual({ claudeCode: { options: { disallowedTools } } });
  }, TIMEOUT);

  it('keeps a session that only reads to its folder and the task\'s files, without a repository\'s Claude settings, and points once to the instructions that this leaves out', async () => {
    const profile = { readOnlyTurnPolicy: { ...CLAUDE_AGENT_ACP_PROFILE.readOnlyTurnPolicy as Extract<AcpRuntimeProfile['readOnlyTurnPolicy'], { kind: 'SESSION_MODE' }>, modeId: 'read-only' } };
    const s = await chatHost(profile);
    const chat = randomUUID();
    for (const text of ['[agent-test:answer] What is here?', '[agent-test:answer] And why?']) await s.ended((await s.ask(chat, text)).id);
    await s.ended((await s.turn('[agent-test:answer] Work on it.')).id);
    const [reading, working] = (await s.received('session/new')).map((entry) => entry.meta);
    const contained = { claudeCode: { options: {
      settingSources: ['user'],
      settings: { permissions: { blockReadsOutsideWorkingDirectories: true } }
    } } };
    expect(reading).toMatchObject(contained);
    expect(working).toBeUndefined();
    const blocks = (await s.prompts()).map((prompt) => prompt!.filter((block) => block.includes('did not load')).length);
    expect(blocks).toEqual([1, 0, 0]);
    // Claude keeps none of these options with a session, so one that opens again after a start takes them again.
    await s.close();
    const again = await openHost(s.environment, profile);
    cleanups.push(again.close);
    const sent = await again.service.sendSideChatMessage({ taskId: s.task.id, chatId: chat, side: 'SIDE', id: randomUUID(), text: '[agent-test:answer] And now?' });
    await settledMessage(again.service, s.task.id, sent.id);
    const [resumed, ...more] = await s.received('session/resume');
    expect(resumed!.meta).toMatchObject(contained);
    expect(more).toEqual([]);
  }, TIMEOUT);

  it('keeps Claude from changing the files that the person gave, in every access and after a restart', async () => {
    const { claudeCodeGiven } = CLAUDE_AGENT_ACP_PROFILE;
    const profile = { claudeCodeGiven };
    const s = await chatHost(profile);
    const folder = path.join(s.environment.root, 'profile', 'storage', 'files', 'task', 'attachments', 'tasks', s.task.id);
    const kept = { claudeCode: { options: claudeCodeGiven!([folder]) } };
    expect(JSON.stringify(kept)).toContain(`${s.task.id}/**`);
    // The task has no file yet: one that comes later is as safe.
    await s.ended((await s.turn('[agent-test:answer] Work on it.')).id);
    await s.ended((await s.ask(randomUUID(), '[agent-test:answer] What is here?')).id);
    expect((await s.received('session/new')).map((entry) => entry.meta)).toEqual([kept, kept]);
    await s.close();
    const again = await openHost(s.environment, profile);
    cleanups.push(again.close);
    await sendTurn(again.service, { taskId: s.task.id, text: '[agent-test:answer] Go on.' });
    expect((await s.received('session/resume')).map((entry) => entry.meta)).toEqual([kept]);
  }, TIMEOUT);

  it('says that the agent needs a sign-in where a side chat\'s session does not open, and keeps its message', async () => {
    const s = await chatHost();
    await fs.writeFile(path.join(s.environment.root, 'runtime', 'home', 'agent-test-signed-out'), '');
    const chatId = randomUUID();
    const looked = sideChatFilesLookedAt(s.service, chatId);
    const sent = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId, side: 'SIDE', id: randomUUID(), text: '[agent-test:answer] What is here?' });
    expect(await settledMessage(s.service, s.task.id, sent.id)).toMatchObject({ state: 'WAITING', held: true });
    expect(await looked).toBeUndefined();
    const detail = await s.detail();
    const { pause } = detail.chats.find((chat) => chat.id === chatId)!;
    expect(pause).toMatchObject({ cause: 'SIGNED_OUT' });
    expect(detail.runs.find((run) => run.chatId === chatId)).toMatchObject({ status: 'FAILED', terminalReason: pause!.detail });
  }, TIMEOUT);

  it('ends a chat that only reads where its agent leaves the read-only mode, and no turn on a task', async () => {
    const s = await chatHost();
    const run = await s.ask(randomUUID(), '[agent-test:leave-read-only] What is here?');
    await vi.waitFor(async () => expect((await s.detail()).runs.find((candidate) => candidate.id === run.id)).toMatchObject({
      status: 'FAILED', terminalReason: 'Deterministic ACP test runtime left its read-only mode, so Task Monki ended the turn.'
    }), { timeout: 30_000, interval: 25 });
    const work = await s.turn('[agent-test:leave-read-only] Work on it.');
    await vi.waitFor(async () => expect((await s.log()).filter((entry) => entry.event === 'turn')).toHaveLength(2), { timeout: 30_000, interval: 25 });
    expect((await s.detail()).runs.find((candidate) => candidate.id === work.id)?.status).toBe('RUNNING');
    await s.service.stopChat({ taskId: s.task.id });
  }, TIMEOUT);

  it('reads nothing in a folder where the agent\'s own sandbox lets it write', async () => {
    const environment = await deterministicAcpEnvironment();
    const { service, close } = await openHost(environment, { readOnlyTurnPolicy: {
      kind: 'DEDICATED_PROCESS', policyId: 'test/read-only-process@v1', detail: 'Reads in a process of its own.', platform: process.platform,
      launchArgv: [environment.providerScriptPath], startupFailurePattern: /never/u
    } });
    cleanups.push(close);
    const repositoryId = (await service.addRepository(environment.repository)).id;
    const id = randomUUID();
    // The repository of this test is in the folder for temporary files, which such a sandbox leaves open.
    const { taskId } = await service.startTalk({ repositoryId, id, text: '[agent-test:answer] What is here?', settings: { runtimeId: 'deterministic-acp', model: 'deterministic' } });
    const message = await settledMessage(service, taskId, id);
    expect(message.state).toBe('NOT_SENT');
    expect(message.detail).toContain('could change files in');
  }, TIMEOUT);

  it('ends a turn that ran when the app closed, and goes on in it after the start', async () => {
    const s = await chatHost();
    const run = await s.turn('[agent-test:cancel] Wait.');
    await s.close();
    const again = await openHost(s.environment);
    cleanups.push(again.close);
    const detail = () => again.service.getTaskDetail(s.task.id);
    await vi.waitFor(async () => {
      const lost = (await detail()).runs.find((candidate) => candidate.id === run.id)!;
      expect(lost.status).toBe('FAILED');
      expect(turnFailure(lost)?.cause).toBe('APP_CLOSED');
    }, { timeout: 10_000, interval: 25 });
    const next = await sendTurn(again.service, { taskId: s.task.id, text: '[agent-test:answer] Go on.' });
    await vi.waitFor(async () => expect((await detail()).runs.find((candidate) => candidate.id === next.id)!.status).toBe('COMPLETED'), { timeout: 10_000, interval: 25 });
  }, TIMEOUT);

  it('goes on with the chat\'s story where the agent no longer has the session, and says so', async () => {
    const s = await chatHost();
    const first = await s.turn('[agent-test:answer] The word is pelican.');
    await s.ended(first.id);
    await s.close();
    // As Claude Code does by itself with sessions that are old.
    await fs.rm(path.join(s.environment.root, 'runtime', 'home', 'deterministic-acp-sessions'), { recursive: true });
    const again = await openHost(s.environment);
    cleanups.push(again.close);
    const next = await sendTurn(again.service, { taskId: s.task.id, text: '[agent-test:answer] Which word?' });
    expect(next.sessionId).not.toBe(first.sessionId);
    expect(next.handover).toEqual({ messages: 1, messagesTotal: 1, answers: 1, answersTotal: 1 });
    expect((await s.prompts()).at(-1)!.join('\n')).toContain('The word is pelican.');
  }, TIMEOUT);

  it('hands a message to the running turn, and opens the next turn with one that came as it ended', async () => {
    const s = await chatHost({ confirmsSteering: true });
    const run = await s.turn('[agent-test:cancel] Wait.');
    const message = async (id: string) => (await s.detail()).chatMessages.find((item) => item.id === id)!;
    const joined = await s.service.sendChatMessage({ taskId: s.task.id, id: randomUUID(), text: 'Keep the old name.' });
    await vi.waitFor(async () => expect(await message(joined.id)).toMatchObject({ state: 'HANDED_OVER', joined: true, runId: run.id }));
    const late = await s.service.sendChatMessage({ taskId: s.task.id, id: randomUUID(), text: '[agent-test:too-late] [agent-test:answer] And test it.' });
    const next = await settledMessage(s.service, s.task.id, late.id);
    expect(next.state).toBe('READ');
    expect(next.joined).toBeUndefined();
    expect(next.runId).not.toBe(run.id);
    await s.ended(next.runId!);
    expect((await s.ended(run.id)).status).toBe('COMPLETED');
    expect((await message(joined.id)).state).toBe('READ');
    expect(await s.received('_session/steering')).toHaveLength(2);
  }, TIMEOUT);

  it('begins a side chat as a copy of the main session, and with the chat\'s story once the main agent works on', async () => {
    const s = await chatHost({ copiesSessions: true });
    const main = await s.turn('[agent-test:complete] Write the file.');
    await s.ended(main.id);
    const question = '[agent-test:answer] Why this file?';
    const copied = await s.ask(randomUUID(), question);
    expect(await s.session(copied.sessionId)).toMatchObject({ forkedFromSessionId: main.sessionId, role: 'SIDE' });
    expect(copied.handover).toBeUndefined();
    expect((await s.prompts()).at(-1)!.at(-1)).toBe(question);
    expect(await s.received('session/fork')).toHaveLength(1);

    // A copy would hold the turn under way as well, so this chat reads what was said instead.
    const working = await s.turn('[agent-test:cancel] Wait.');
    const told = await s.ask(randomUUID(), question);
    expect(told.handover).toMatchObject({ messages: 2, messagesTotal: 2 });
    expect((await s.prompts()).at(-1)!.at(-1)).toContain('Below is the main chat until now');
    expect(await s.received('session/fork')).toHaveLength(1);
    expect((await s.detail()).runs.find((run) => run.id === working.id)?.status).toBe('RUNNING');
  }, TIMEOUT);

  it('tells an agent whose memory was copied into a branch which folder is its own now', async () => {
    const s = await chatHost({ copiesSessions: true });
    const main = await s.turn('[agent-test:complete] Write the file.');
    await s.ended(main.id);
    const branch = await s.service.branchChat({ taskId: s.task.id, runId: main.id });
    await sendTurn(s.service, { taskId: branch.taskId, text: '[agent-test:answer] And now?' });
    const { worktrees, agentSessions } = await s.service.getTaskDetail(branch.taskId);
    expect(agentSessions[0]).toMatchObject({ forkedFromSessionId: main.sessionId, worktreePath: worktrees[0]!.worktreePath });
    const words = (await s.prompts()).at(-1)!.at(-1)!;
    expect(words.startsWith('[agent-test:answer] And now?')).toBe(true);
    expect(words).toContain(`Your folder is now ${worktrees[0]!.worktreePath}`);
  }, TIMEOUT);

  it('goes from one agent to another and back, each with what was said before it, also after the app was closed', async () => {
    const s = await chatHost({}, { second: true });
    const first = await s.turn('[agent-test:answer] What is here?');
    await s.ended(first.id);
    const other = { ...SETTINGS, runtimeId: SECOND.id };
    const taken = await sendTurn(s.service, { taskId: s.task.id, text: '[agent-test:answer] And why?', settings: other });
    await s.ended(taken.id);
    expect(taken).toMatchObject({ runtimeId: SECOND.id, handover: { fromRuntimeId: 'deterministic-acp', messages: 1, answers: 1 } });
    expect((await s.detail()).task.runtimeId).toBe(SECOND.id);
    expect((await s.prompts()).at(-1)!.at(-1)).toContain('[agent-test:answer] What is here?');
    await s.close();
    const again = await openHost(s.environment, {}, { second: true });
    cleanups.push(again.close);
    const back = await sendTurn(again.service, { taskId: s.task.id, text: '[agent-test:answer] And now?', settings: SETTINGS });
    expect(back).toMatchObject({ runtimeId: 'deterministic-acp', handover: { fromRuntimeId: SECOND.id, messages: 2 } });
  }, TIMEOUT);

  it('takes the first name that its agent gives it, where it only had its first words', async () => {
    const s = await chatHost();
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ repositoryId: s.task.repositoryId, id, text: '[agent-test:answer] [agent-test:names] Where is it?', settings: SETTINGS });
    await vi.waitFor(async () => expect((await s.service.getTaskDetail(taskId)).task.title).toBe('Where sync lives'), { timeout: 30_000, interval: 25 });
    // The person named this one.
    await s.ended((await s.turn('[agent-test:answer] [agent-test:names] Where is it?')).id);
    expect((await s.detail()).task.title).toBe('A chat');
    expect((await s.service.getTaskDetail(taskId)).task.title).toBe('Where sync lives');
  }, TIMEOUT);

  it('goes on with its agent after a line that is no message', async () => {
    const s = await chatHost();
    const first = await s.turn('[agent-test:answer] [agent-test:strange-line] What is here?');
    expect((await s.ended(first.id)).finalMessage).toBe('The deterministic answer.');
    await s.ended((await s.turn('[agent-test:answer] And why?')).id);
    expect(new Set((await s.detail()).runs.map((run) => run.serverInstanceId)).size).toBe(1);
  }, TIMEOUT);
});
