import { afterEach, describe, expect, it, vi } from 'vitest';
import { openToolKit } from '../../testSupport/botToolKit';
import { HOUR, ledWork, MINUTE, NOBODY_ELSE, OTHER_AGENT } from '../../testSupport/ledWork';
import { comingTime } from '../../shared/comingTime';
import { withLimitEnd } from '../../shared/turnFailure';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }, 60_000);
const TIMEOUT = 90_000;
const AGENTS = ['claude-agent-acp', 'grok-acp', 'opencode'];
type Kit = Awaited<ReturnType<typeof openToolKit>>;

const turns = async (s: Kit, taskId: string) => (await s.tasks.snapshot()).runs.filter((run) => run.chatId === taskId).sort((left, right) => left.startedAt.localeCompare(right.startedAt));
const agentsOf = async (s: Kit, taskId: string) => (await turns(s, taskId)).map(({ runtimeId }) => runtimeId);
const card = (s: Kit, taskId: string) => vi.waitFor(async () => {
  const [open] = await s.bots.list('questions', { task_id: taskId, state: 'OPEN' });
  expect(open).toBeDefined();
  return open!;
}, s.WAIT);
const wakes = async (s: Kit) => (await s.tasks.snapshot()).chatMessages.filter(({ wake }) => wake);
/** A limit for hours. An agent that takes over writes the file. */
const LONG = 'Do it. [agent-test:limit-for:9000] [agent-test:complete]';
const OUT = 'Do it. [agent-test:auth-refused] [agent-test:complete]';

describe('a task whose agent is out', () => {
  it('goes to the backup of the person\'s rule at a long limit and at a sign-out, once and without a turn of the bot', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    await s.service.bots!.operations.saveBotRule!({ kind: 'Logic', use: { agent: 'claude-agent-acp' }, backup: [{ agent: 'grok-acp' }] });
    await s.service.bots!.operations.saveBotRule!({ kind: 'Tests', use: { agent: 'opencode' }, backup: [{ agent: 'grok-acp' }] });
    for (const [title, brief, kind, before, why] of [['Export', LONG, 'Logic', 'claude-agent-acp', 'Grok took over from Claude. Claude reached its limit'], ['Cases', OUT, 'Tests', 'opencode', 'Grok took over from OpenCode. OpenCode is signed out']] as const) {
      const { task, lead } = await s.led(title, brief, { kind });
      await vi.waitFor(async () => expect((await turns(s, task.id)).map(({ runtimeId, status }) => [runtimeId, status])).toEqual([[before, 'FAILED'], ['grok-acp', 'COMPLETED']]), s.WAIT);
      expect((await lead()).use).toMatchObject({ agent: 'grok-acp', by: 'BACKUP' });
      expect((await s.bots.logOfTask(s.main.id, task.id)).filter(({ kind: sort }) => sort === 'HANDED_OVER').map(({ note }) => note)).toEqual([why]);
    }
    expect((await wakes(s)).flatMap(({ wake }) => wake!.notices).filter((words) => /limit|signed out/u.test(words))).toEqual([]);
  }, TIMEOUT);

  it('stays with the agent that the person chose: a card offers another one, and only their press gives it', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    await s.service.bots!.operations.saveBotRule!({ kind: 'Logic', use: { agent: 'claude-agent-acp' }, backup: [{ agent: 'opencode' }] });
    const use = { agent: 'grok', why: 'You said so', quote: 'Let Grok do this' } as const;
    const out = await s.led('Export', OUT, { use });
    const asked = await card(s, out.task.id);
    expect(asked).toMatchObject({ words: 'Grok is signed out', answers: ['Give it to Claude', 'Sign in'], waits: [out.task.id], then: [{ do: 'GIVE', use: { agent: 'claude-agent-acp' } }, { do: 'SIGN_IN', agent: 'grok-acp' }] });
    await expect(s.service.bots!.operations.answerBotQuestion!({ id: asked.id, index: 1 })).rejects.toThrow('Sign in to the agent.');
    expect(await agentsOf(s, out.task.id)).toEqual(['grok-acp']);
    await s.service.bots!.operations.answerBotQuestion!({ id: asked.id, index: 0 });
    await vi.waitFor(async () => expect((await turns(s, out.task.id)).at(-1)).toMatchObject({ runtimeId: 'claude-agent-acp', status: 'COMPLETED' }), s.WAIT);
    // The person chose again, so this stands as firmly.
    expect((await out.lead()).use).toMatchObject({ agent: 'claude-agent-acp', by: 'PERSON' });
  }, TIMEOUT);

  it('waits for the end of the limit where the person says so, and never moves by itself', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    const { task, lead } = await s.led('Export', LONG, { use: { agent: 'grok', why: 'You said so', quote: 'Let Grok do this' } });
    const asked = await card(s, task.id);
    await s.service.bots!.operations.answerBotQuestion!({ id: asked.id, index: asked.answers.indexOf('Wait') });
    await s.service.bots!.watch.settled();
    // The card named the time at which it goes on, in the words of the other pages.
    expect(asked.words).toBe(`Grok is at its limit until ${comingTime((await s.tasks.getChat(task.id))!.goesOn!.at)}`);
    expect(await s.bots.list('questions', { task_id: task.id, state: 'OPEN' })).toEqual([]);
    expect([await agentsOf(s, task.id), (await lead()).use.agent]).toEqual([['grok-acp'], 'grok-acp']);
  }, TIMEOUT);

  it('begins with another agent where the one that was planned is out by then', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    await s.service.bots!.operations.saveBotRule!({ kind: 'Logic', use: { agent: 'grok-acp' }, backup: [{ agent: 'opencode' }] });
    const first = await s.led('First', 'Do it. [agent-test:complete]', { kind: 'Tests' });
    await first.first();
    const second = await s.led('Second', 'Do it. [agent-test:complete]', { after: first.ref });
    expect((await second.lead()).use.agent).toBe('grok-acp');
    // Grok reaches its limit in work of the person.
    const own = await s.service.createTask({ title: 'Own', prompt: 'Own', repositoryId: s.repository.id });
    await s.service.sendChatMessage({ taskId: own.id, id: crypto.randomUUID(), text: LONG, settings: await s.service.bots!.agents.settingsFor({ agent: 'grok-acp', access: 'ASK', by: 'PERSON', why: '-', since: '' }) });
    await vi.waitFor(async () => expect((await turns(s, own.id)).at(-1)?.status).toBe('FAILED'), s.WAIT);
    // The app may review it at this moment. Nobody marks it as done before that is over.
    await vi.waitFor(() => s.service.transitionTask({ taskId: first.task.id, toPhase: 'DONE' }), s.WAIT);
    await vi.waitFor(async () => expect((await turns(s, second.task.id)).at(-1)).toMatchObject({ runtimeId: 'opencode', status: 'COMPLETED' }), s.WAIT);
    expect((await second.lead()).before).toEqual([]);
  }, TIMEOUT);
});

describe('a limit that no rule settles', () => {
  it('is told to the bot, and the task goes on at its end where the bot leaves it', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export', NOBODY_ELSE);
    const until = new Date(Date.now() + 5 * HOUR).toISOString();
    await work.fail(task.id, withLimitEnd('You reached your usage limit.', until));
    expect(await work.hearAll()).toEqual([expect.stringMatching(/Antigravity is at its limit until .*\. The task waits\. You can give it to another agent\.$/u)]);
    await work.watch.settled();
    expect((await work.store.getChat(task.id))?.goesOn?.at).toBe(until);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  it('is over for a task whose agent came back, which goes on once', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export', { use: { ...OTHER_AGENT, by: 'PERSON', why: 'You chose it' } });
    await work.fail(task.id, 'You reached your usage limit.');
    await work.watch.settled();
    expect(await work.bots.list('questions', { task_id: task.id, state: 'OPEN' })).toMatchObject([{ words: 'Antigravity is at its limit' }]);
    expect((await work.runsOf(task.id))).toHaveLength(1);
    // Nobody knows its end, so the next turn finds out after an hour.
    await work.pass(61 * MINUTE);
    await work.works(task.id);
    expect((await work.messagesOf(task.id)).at(-1)).toMatchObject({ text: 'Continue', fromBot: { name: 'Monki' } });
    expect(await work.bots.list('questions', { task_id: task.id, state: 'OPEN' })).toEqual([]);
  }, 60_000);
});

describe('the model of a led task', () => {
  it('is its agent\'s own where the chosen one is gone, and the row says so', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export', { use: { agent: 'codex', model: 'scenario-old', effort: 'high', access: 'ASK', by: 'PERSON', why: 'You chose it', since: new Date().toISOString() } });
    await work.fail(task.id, 'Model scenario-old does not exist.');
    await work.watch.settled();
    await work.works(task.id);
    expect((await work.runOf(task.id))?.requestedSettings.model).toBe('scenario-model');
    expect((await work.leadOf(task.id)).use).toMatchObject({ model: 'scenario-model', by: 'PERSON', why: 'scenario-old is gone' });
  }, 60_000);

  it('is told to the bot once where its agent took another one than it was asked for', async () => {
    const work = await ledWork();
    const { task, run } = await work.lead('Export');
    await work.taskRuntime.recordAgentSettingsObservation({
      taskId: task.id, iterationId: run.iterationId, sessionId: run.sessionId, runtimeId: run.runtimeId, source: 'THREAD_SETTINGS_NOTIFICATION', settings: { model: 'scenario-small', reasoningEffort: 'low' }
    }, 'other-model');
    await work.finish(task.id, { file: null });
    expect(await work.hearAll()).toContainEqual(expect.stringMatching(/: Codex ran on scenario-small, low, not on scenario-model/u));
  }, 60_000);
});

describe('who reviews a change of a bot\'s task', () => {
  const reviewed = (s: Kit, taskId: string) => vi.waitFor(async () => {
    const review = (await s.tasks.snapshot()).runs.find((run) => run.taskId === taskId && run.mode === 'REVIEW');
    expect(review).toBeDefined();
    return review!.runtimeId;
  }, s.WAIT);

  it('is another agent than the author, as the person\'s rule says and with its backup', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    await s.service.bots!.operations.saveBotRule!({ kind: 'Reviews', use: { agent: 'grok-acp' }, backup: [{ agent: 'opencode' }] });
    const by = async (title: string, agent: 'grok' | 'claude') => reviewed(s, (await s.led(title, 'Do it. [agent-test:complete]', { use: { agent, why: 'Quick' } })).task.id);
    expect(await by('Export', 'claude')).toBe('grok-acp');
    expect(await by('Header', 'grok')).toBe('opencode');
  }, TIMEOUT);

  it('is never one at its limit', async () => {
    const s = await openToolKit(cleanups, { agents: AGENTS });
    await s.service.updateAppSettings({ reviewRuntimeId: 'grok-acp' });
    const own = await s.service.createTask({ title: 'Own', prompt: 'Own', repositoryId: s.repository.id });
    await s.service.sendChatMessage({ taskId: own.id, id: crypto.randomUUID(), text: LONG, settings: await s.service.bots!.agents.settingsFor({ agent: 'grok-acp', access: 'ASK', by: 'PERSON', why: '-', since: '' }) });
    await vi.waitFor(async () => expect((await s.service.bots!.operations.readBotAgents!()).find(({ agent }) => agent === 'grok-acp')?.limit).toBeDefined(), s.WAIT);
    const { task } = await s.led('Export', 'Do it. [agent-test:complete]', { use: { agent: 'claude', why: 'Quick' } });
    expect(await reviewed(s, task.id)).not.toBe('grok-acp');
  }, TIMEOUT);
});
