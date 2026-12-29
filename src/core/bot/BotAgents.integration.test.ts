import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';
import { isTurnUnderWay } from '../../shared/chat';
import { ranOtherwise } from '../../shared/botAgents';
import type { BotToolInputs } from './BotToolContract';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }, 60_000);
const TIMEOUT = 90_000;
const AGENTS = ['claude-agent-acp', 'grok-acp', 'opencode'];

type Kit = Awaited<ReturnType<typeof openToolKit>>;
type Use = BotToolInputs['set_agent']['use'];
const set = (task: string, use: Use, handover: string, now?: true) => calls('set_agent', { task, use, handover, ...(now ? { now } : {}) });

/** What happened in the chat of a task: its turns in order, its messages, its worktrees. */
async function story(s: Kit, taskId: string) {
  const all = await s.tasks.snapshot();
  const runs = all.runs.filter((run) => run.chatId === taskId).sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  return { runs, messages: all.chatMessages.filter((message) => message.chatId === taskId), worktrees: all.worktrees.filter((worktree) => worktree.taskId === taskId), sessions: all.agentSessions.filter((session) => session.taskId === taskId) };
}
const quiet = (s: Kit, taskId: string, turns: number) => vi.waitFor(async () => {
  const { runs, messages } = await story(s, taskId);
  expect(runs).toHaveLength(turns);
  expect(runs.every(({ status }) => !isTurnUnderWay(status)) && messages.every(({ state }) => state !== 'WAITING')).toBe(true);
}, s.WAIT);
const working = (s: Kit, taskId: string) => vi.waitFor(async () => expect((await story(s, taskId)).runs.at(-1)?.status).toBe('RUNNING'), s.WAIT);
/** No turn began before the one before it was over. */
const oneAfterTheOther = (runs: Awaited<ReturnType<typeof story>>['runs']) => runs.every((run, index) => index === 0 || (runs[index - 1]!.endedAt ?? '~') <= run.startedAt);

describe('a task that changes its agent', () => {
  it('goes through three agents on one branch and loses neither a file nor a word', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Write the export. [agent-test:complete]', { use: { agent: 'claude', why: 'Knows it' } });
    await task.first();
    const { id } = await s.service.sendChatMessage({ taskId: task.task.id, id: randomUUID(), text: 'File names start with the date. [agent-test:answer]' });
    await s.settled(task.task.id, id);
    const { worktreePath } = (await story(s, task.task.id)).worktrees[0]!;
    await fs.writeFile(path.join(worktreePath, 'notes.txt'), 'By hand.\n');

    const { said } = await s.ask('Give it to Grok, then on.', [set(task.ref, { agent: 'grok', why: 'Another view', quote: 'Give it to Grok' }, 'The date column works. Reading the file twice did not help.')]);
    expect(said[0]).toMatch(/^Grok.*, as the person said\. It begins as soon as no turn runs/u);
    await quiet(s, task.task.id, 3);
    const now = await s.ask('Give it to OpenCode now.', [set(task.ref, { agent: 'opencode', why: 'You said so', quote: 'Give it to OpenCode' }, 'Go on with the header.', true)]);
    expect(now.said[0]).toMatch(/^OpenCode.*, as the person said\. It begins now\./u);
    await quiet(s, task.task.id, 4);

    const { runs, worktrees, sessions } = await story(s, task.task.id);
    expect(runs.map(({ runtimeId }) => runtimeId)).toEqual(['claude-agent-acp', 'claude-agent-acp', 'grok-acp', 'opencode']);
    expect(oneAfterTheOther(runs)).toBe(true);
    expect(new Set(sessions.map(({ id: session }) => session)).size).toBe(3);
    expect(worktrees).toHaveLength(1);
    expect(await fs.readFile(path.join(worktreePath, 'notes.txt'), 'utf8')).toBe('By hand.\n');
    expect(await fs.readFile(path.join(worktreePath, 'agent-output.txt'), 'utf8')).toContain('DETERMINISTIC_AGENT_OK');
    const prompts = (await s.log()).filter(({ event }) => event === 'turn').map(({ blocks }) => blocks.join('\n'));
    const last = prompts.find((text) => text.includes('Go on with the header.') && text.includes('You take over this chat'))!;
    for (const words of ['You take over this chat from Grok.', 'Write the export.', 'File names start with the date.', 'The date column works. Reading the file twice did not help.', 'Do this.', 'Give it to OpenCode now.', 'agent-output.txt']) expect(last).toContain(words);

    expect(await task.lead()).toMatchObject({ use: { agent: 'opencode', by: 'WORDS' }, before: [{ agent: 'claude-agent-acp' }, { agent: 'grok-acp' }] });
    expect((await s.bots.logOfTask(s.main.id, task.task.id)).filter(({ kind }) => kind === 'HANDED_OVER').map(({ note }) => note)).toEqual(['Grok took over from Claude. You said so', 'OpenCode took over from Grok. You said so']);
  }, TIMEOUT);

  it('waits for the end of the turn that runs, or ends it, and then the new agent begins before the words that wait', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Work. [agent-test:cancel]');
    await working(s, task.task.id);
    await s.service.sendChatMessage({ taskId: task.task.id, id: randomUUID(), text: 'And a header.', delivery: 'AFTER_TURN' });
    await s.bots.save('leads', { ...await task.lead(), asked: [] });
    const gift = (id: string, agent: string, now: boolean) => s.service.bots!.operations.chooseTaskAgent!({ taskId: task.task.id, use: { agent }, ...(now ? { now: true as const } : {}) }).then(() => id);
    await gift('one', 'grok-acp', false);
    expect((await story(s, task.task.id)).runs).toMatchObject([{ status: 'RUNNING', runtimeId: 'deterministic-acp' }]);
    // The row says who works until then, and the list of what happened does not tell the person their own press.
    const { now } = (await s.service.bots!.operations.getBot!({ botId: s.main.id }))!.work;
    expect(now.find((row) => row.taskId === task.task.id)).toMatchObject({ use: { agent: 'grok-acp' }, works: { agent: 'deterministic-acp' } });
    expect((await s.bots.logOfTask(s.main.id, task.task.id)).filter(({ kind }) => kind === 'HANDED_OVER')).toMatchObject([{ own: true }]);
    await gift('two', 'opencode', true);
    await vi.waitFor(async () => expect((await story(s, task.task.id)).runs.map(({ runtimeId }) => runtimeId)).toEqual(['deterministic-acp', 'opencode']), s.WAIT);
    await vi.waitFor(async () => expect((await story(s, task.task.id)).messages.map(({ text, state, held }) => [text, state, held])).toEqual([['Work. [agent-test:cancel]', 'READ', undefined], ['And a header.', 'WAITING', undefined], ['Continue', 'READ', undefined]]), s.WAIT);
    const { runs, messages } = await story(s, task.task.id);
    expect(messages[2]!.runId).toBe(runs[1]!.id);
    expect(oneAfterTheOther(runs)).toBe(true);
    // The one that never began is not among those that worked on it.
    expect(await task.lead()).toMatchObject({ use: { agent: 'opencode', by: 'PERSON' }, before: [{ agent: 'deterministic-acp' }] });
  }, TIMEOUT);

  it('keeps its session where only the model or the effort is another one, and runs with exactly these', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Do it. [agent-test:complete]', { use: { agent: 'claude', model: 'Deterministic', effort: 'High', why: 'Hard' } });
    const first = await task.first();
    const { said } = await s.ask('Less.', [
      set(task.ref, { agent: 'claude', model: 'Opus', why: 'Better' }, 'Go on.'), set(task.ref, { agent: 'claude', model: 'quick', effort: 'high', why: 'Quicker' }, 'Go on.'),
      set(task.ref, { agent: 'claude', model: 'quick', effort: 'low', why: 'Quicker' }, 'Go on. [agent-test:answer]')
    ]);
    expect(said.slice(0, 2)).toEqual(['claude-agent-acp has no model "Opus". It has Deterministic and Deterministic quick.', 'Deterministic quick has no effort "high". It has low.']);
    await quiet(s, task.task.id, 2);
    const { runs, sessions } = await story(s, task.task.id);
    expect(sessions).toHaveLength(1);
    expect(runs.map(({ requestedSettings: { model, reasoningEffort } }) => [model, reasoningEffort])).toEqual([['deterministic', 'high'], ['deterministic-quick', 'low']]);
    const { agentSettingsObservations: observed } = await s.tasks.snapshot();
    expect(runs[0]!.id).toBe(first.id);
    // What the agent itself said that it has in each turn.
    for (const [index, model, reasoningEffort] of [[0, 'deterministic', 'high'], [1, 'deterministic-quick', 'low']] as const) {
      const said = observed.filter(({ observedAt }) => observedAt >= runs[index]!.startedAt && observedAt <= runs[index]!.endedAt!);
      expect(said.at(-1)?.settings).toMatchObject({ model, reasoningEffort });
      expect(ranOtherwise(runs[index]!, observed)).toBeUndefined();
    }
  }, TIMEOUT);

  it('keeps the effort where the next model offers it, and names it', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Do it. [agent-test:complete]', { use: { agent: 'claude', model: 'deterministic', effort: 'low', why: 'Small' } });
    await task.first();
    await s.ask('Quicker.', [set(task.ref, { agent: 'claude', model: 'quick', why: 'Quicker' }, 'Go on. [agent-test:answer]')]);
    await quiet(s, task.task.id, 2);
    expect((await task.lead()).use).toMatchObject({ model: 'deterministic-quick', effort: 'low' });
    expect((await story(s, task.task.id)).runs[1]!.requestedSettings).toMatchObject({ model: 'deterministic-quick', reasoningEffort: 'low' });
  }, TIMEOUT);

  it('shows the model that really ran where the agent took another one by itself', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Do it. [agent-test:switch-model]', { use: { agent: 'claude', model: 'deterministic', effort: 'high', why: 'Hard' } });
    await vi.waitFor(async () => {
      const [row] = (await s.service.bots!.operations.getBot!({ botId: s.main.id }))!.work.now;
      expect(row?.use).toMatchObject({ agent: 'claude-agent-acp', model: 'deterministic-quick', effort: 'low' });
    }, s.WAIT);
    // What was chosen stays what it is.
    expect((await task.lead()).use).toMatchObject({ model: 'deterministic', effort: 'high' });
  }, TIMEOUT);

  it('is given once, also where the app closed between the choice and the task', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders');
    await task.first();
    const messageId = randomUUID();
    const lead = await task.lead();
    await s.restart(async () => undefined);
    await s.bots.save('leads', { ...lead, use: { ...lead.use, agent: 'grok-acp', by: 'BOT', why: 'Quicker' }, before: [lead.use], giving: { messageId, words: 'Take the header. [agent-test:answer]' } });
    await s.restart();
    await quiet(s, task.task.id, 2);
    await s.restart();
    const { runs, messages } = await story(s, task.task.id);
    expect(runs.map(({ runtimeId }) => runtimeId)).toEqual(['deterministic-acp', 'grok-acp']);
    expect(messages.filter(({ id }) => id === messageId)).toHaveLength(1);
    expect((await task.lead()).giving).toBeUndefined();
  }, TIMEOUT);
});

describe('a choice of the person', () => {
  it('is moved by nothing that the bot does, whether they made it in the menu, in the task or in words', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const task = await s.led('Export orders', 'Do it. [agent-test:complete]', { use: { agent: 'claude', why: 'Knows it' } });
    await task.first();
    const wish = [set(task.ref, { agent: 'opencode', why: 'Better' }, 'Go on.')];
    // In the field of the task: the app keeps it as the chat's settings.
    await s.service.updateChat({ taskId: task.task.id, settings: { runtimeId: 'grok-acp', model: 'deterministic' } });
    await vi.waitFor(async () => expect((await task.lead()).use).toMatchObject({ agent: 'grok-acp', by: 'PERSON', why: 'You chose it' }), s.WAIT);
    expect((await s.ask('Go on.', wish)).said).toEqual(['The person chose Grok for this. Ask them.']);
    await s.service.bots!.operations.chooseTaskAgent!({ taskId: task.task.id, use: { agent: 'claude-agent-acp', model: 'deterministic', effort: 'low' } });
    expect((await s.ask('Go on.', wish)).said).toEqual(['The person chose Claude for this. Ask them.']);
    // No turn ran for a choice alone.
    expect((await story(s, task.task.id)).runs).toHaveLength(1);

    const other = await s.led('Email it', 'Do it. [agent-test:answer]');
    await other.first();
    await s.ask('Let Grok do this.', [set(other.ref, { agent: 'grok', why: 'You said so', quote: 'Let Grok do this' }, 'Go on. [agent-test:answer]')]);
    expect((await s.ask('Go on.', [set(other.ref, { agent: 'opencode', why: 'Better' }, 'Go on.')])).said).toEqual(['The person chose Grok for this. Ask them.']);
    expect((await other.lead()).use.agent).toBe('grok-acp');
  }, TIMEOUT);

  it('stands as a rule against the bot\'s wish, until the agent failed twice in the same way', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const { saveBotRule, removeBotRule } = s.service.bots!.operations;
    const rule = await saveBotRule!({ kind: 'logic', use: { agent: 'claude-agent-acp' }, backup: [] });
    expect(rule).toMatchObject({ kind: 'Logic', source: { kind: 'WRITTEN' } });
    const task = await s.led('Export orders', 'Do it. [agent-test:answer]', { use: { agent: 'grok', why: 'Quicker' } });
    await task.first();
    expect((await task.lead()).use).toMatchObject({ agent: 'claude-agent-acp', by: 'RULE', ruleId: rule.id });
    const wish = [set(task.ref, { agent: 'grok', why: 'Failed twice' }, 'It ends with an error. [agent-test:answer]')];
    expect((await s.wake('News.', wish)).said).toEqual(['The person has a rule for logic: claude-agent-acp. Leave it, or ask them.']);
    // This turn fails, and so does the one with which the app goes on by itself.
    await s.wake('News.', [calls('write_to_task', { task: task.ref, message: 'Again.' })]);
    await vi.waitFor(async () => expect((await story(s, task.task.id)).runs.map(({ status }) => status)).toEqual(['COMPLETED', 'FAILED', 'FAILED']), s.WAIT);
    expect((await s.wake('News.', wish)).said[0]).toMatch(/^Grok.*, your choice\. It begins/u);

    // Changed in place it stays one rule, and another one for the same work takes its place.
    await saveBotRule!({ id: rule.id, kind: 'Tests', use: { agent: 'opencode' }, backup: [{ agent: 'grok-acp' }] });
    const second = await saveBotRule!({ kind: 'Tests', use: { agent: 'grok-acp' }, backup: [] });
    expect((await s.bots.list('rules', { state: 'ACTIVE' })).map(({ id }) => id)).toEqual([second.id]);
    await removeBotRule!({ id: second.id });
    expect(await s.bots.list('rules', { state: 'ACTIVE' })).toEqual([]);
  }, TIMEOUT);
});

describe('the access of a led task', () => {
  it('is the bot\'s own and never its agent\'s preset, and full access of one agent does not go over to the next', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    // The preset of these agents is full access.
    const presets = (await s.service.readAgents()).find(({ agent }) => agent === 'grok-acp')!.presets;
    expect(presets.find(({ id }) => id === 'full-access')).toBeDefined();
    const task = await s.led('Export orders', 'Do it. [agent-test:complete]', { use: { agent: 'grok', why: 'Quick' } });
    expect((await task.first()).requestedSettings).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'user' });
    // The person gives it to this agent, in this task.
    await s.service.updateChat({ taskId: task.task.id, settings: { runtimeId: 'grok-acp', approvalPolicy: 'never', sandbox: 'DANGER_FULL_ACCESS' } });
    await vi.waitFor(async () => expect((await task.lead()).use).toMatchObject({ agent: 'grok-acp', access: 'FULL', by: 'BOT' }), s.WAIT);
    await s.ask('Give it to Claude.', [set(task.ref, { agent: 'claude', why: 'You said so', quote: 'Give it to Claude' }, 'Go on. [agent-test:answer]')]);
    await quiet(s, task.task.id, 2);
    expect((await story(s, task.task.id)).runs.at(-1)).toMatchObject({ runtimeId: 'claude-agent-acp', requestedSettings: { approvalPolicy: 'on-request' } });
    expect((await task.lead()).use.access).toBe('ASK');
  }, TIMEOUT);
});

describe('what a bot knows about the agents', () => {
  it('is what the app saw: who can work, with which models, and who is at a limit until when', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const { said: [before] } = await s.ask('Who is there?', [calls('look_at_agents', { agent: 'grok' })]);
    expect(before).toBe('grok-acp: ready, limit not known. Models: Deterministic (low, medium, high), Deterministic quick (low). Reviews and answers questions.\nThere is no rule yet.');
    const task = await s.led('Export orders', 'Do it. [agent-test:limit-for:9000]', { use: { agent: 'grok', why: 'Quick' } });
    await task.first();
    const { said } = await s.ask('Now?', [calls('look_at_agents', { agent: 'grok' }), calls('start_task', { project: 'repository', title: 'More', brief: 'More.', kind: 'Logic', use: { agent: 'grok', why: 'Quick' } })]);
    expect(said[0]).toMatch(/^grok-acp: at its limit until (?:tomorrow )?\d\d:\d\d\. Models/u);
    expect(said[1]).toBe('grok-acp is at its limit. Choose another agent with use, or ask the person.');
    expect((await s.service.bots!.operations.readBotAgents!()).find(({ agent }) => agent === 'grok-acp')).toMatchObject({ ready: true, limit: { until: expect.any(String) }, can: ['IMAGES', 'REVIEW', 'READ_ONLY'] });
  }, TIMEOUT);
});
