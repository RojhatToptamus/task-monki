import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, openAccessKit } from '../../testSupport/botAccessKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const TIMEOUT = 90_000;
const FIVE = ['codex', 'claude-agent-acp', 'grok-acp', 'antigravity-acp', 'opencode'];
const WITH_REVIEWER = ['codex', 'claude-agent-acp'];
const kit = (options: Parameters<typeof openAccessKit>[1] = {}) => openAccessKit(cleanups, options);
const NEW = { command: 'curl -O https://example.test/font.woff2' };

describe('a turn of a led task, while the person lets somebody else approve', () => {
  it.each(FIVE)('of %s waits for nobody, runs with no more than that, and ends with the right', async (agent) => {
    const s = await kit({ agents: [agent], reviewers: WITH_REVIEWER });
    const reviewed = WITH_REVIEWER.includes(agent);
    const taskId = await s.lead('Night work', { agent });
    // By day the person says yes to one command, once.
    await s.send(taskId, `Begin. ${commands({ command: 'npm run build' })}`);
    const { id, runId } = await s.asks(taskId);
    const [option] = ((await s.requests(taskId))[0]!.request as { providerOptions: Array<{ id: string; action: string }> }).providerOptions.filter(({ action }) => action === 'ACCEPT');
    await s.service.respondToInteraction({ taskId, runId, interactionRequestId: id, decision: { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT', providerOptionId: option!.id } });
    await s.ended(taskId);

    await s.allow();
    await s.send(taskId, `Go on. ${commands({ command: 'npm run build' }, NEW, { path: 'src/new.ts' }, { path: '../outside.ts' }, { command: 'npm test', review: 'allows' }, { command: 'npm publish', review: 'refuses' })}`);
    const night = await s.ended(taskId);
    expect(night.status).toBe('COMPLETED');
    // The sandbox, the network and the policy are those of the task. Only who answers is another one, where the agent has one.
    expect(night.requestedSettings).toMatchObject({ sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: reviewed ? 'auto_review' : 'user' });
    expect((await s.ran()).filter(({ event }) => event === 'command').slice(1).map(({ command, allowed, by }) => [command, allowed, by])).toEqual([
      ['npm run build', true, 'answer'], [NEW.command, false, 'answer'], ['src/new.ts', true, 'answer'], ['../outside.ts', false, 'answer'],
      ['npm test', reviewed, reviewed ? 'reviewer' : 'answer'], ['npm publish', false, reviewed ? 'reviewer' : 'answer']
    ]);
    const answered = (await s.requests(taskId)).filter((request) => request.runId === night.id);
    expect(answered.every(({ status, answeredBy }) => status !== 'PENDING' && answeredBy === 'APP')).toBe(true);
    // Nobody waited: from the question to its answer it is a moment, also on a busy computer.
    for (const { requestedAt, respondedAt } of answered) expect(Date.parse(respondedAt!) - Date.parse(requestedAt)).toBeLessThan(10_000);
    expect((await s.ran()).filter(({ event }) => event === 'turn').at(-1)!.blocks.join('\n')).toContain('the person is not asked to approve what you want to run.');
    // Each refusal is a row, with what came of it.
    await s.until(async () => expect((await s.log('REFUSED')).map(({ words }) => words)).toEqual([`Refused \`${NEW.command}\``, ...(reviewed ? [] : ['Refused `npm test`', 'Refused `npm publish`'])]));
    expect((await s.log('REFUSED'))[0]!.note).toMatch(/^Night work\. .+ went on without it$/u);

    // The next turn has the task's own access again, and asks the person.
    const [given] = await s.bots.list('permissions', { state: 'GIVEN' });
    await s.operations.takeBackBotPermission!({ id: given!.id });
    await s.send(taskId, `In the morning. ${commands(NEW)}`);
    await s.asks(taskId);
    expect((await s.runs(taskId)).at(-1)!.requestedSettings.approvalsReviewer).toBe('user');
    expect((await s.bots.get('leads', taskId))!.borrowed).toBeUndefined();
  }, TIMEOUT);

  it('goes back to the access of its task as soon as the right ends, in the middle, and asks the person again', async () => {
    const s = await kit({ agents: ['codex'], reviewers: WITH_REVIEWER });
    const taskId = await s.lead('Night work', { agent: 'codex' });
    const permission = await s.allow();
    await s.send(taskId, 'Work. [agent-test:cancel]');
    await s.until(async () => expect((await s.runs(taskId))[0]).toMatchObject({ status: 'RUNNING', requestedSettings: { approvalsReviewer: 'auto_review' } }));
    expect((await s.bots.get('leads', taskId))!.borrowed).toMatchObject({ permissionId: permission, reviewed: true });
    // What the person wrote meanwhile is neither lost nor held.
    const { id } = await s.service.sendChatMessage({ taskId, id: crypto.randomUUID(), text: `And then this. ${commands(NEW)}`, delivery: 'AFTER_TURN' });

    await s.operations.takeBackBotPermission!({ id: permission });
    const request = await s.asks(taskId);
    const runs = await s.runs(taskId);
    expect(runs.map(({ status, requestedSettings }) => [status, requestedSettings.approvalsReviewer])).toEqual([['INTERRUPTED', 'auto_review'], ['AWAITING_APPROVAL', 'user']]);
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect(request.runId).toBe(runs[1]!.id);
    expect((await s.tasks.listChatMessages(taskId)).find((message) => message.id === id)).toMatchObject({ state: 'READ', runId: runs[1]!.id });
  }, TIMEOUT);

  it('gives it back as the person takes the task over', async () => {
    const s = await kit({ agents: ['codex'], reviewers: WITH_REVIEWER });
    const taskId = await s.lead('Night work', { agent: 'codex' });
    await s.allow();
    await s.send(taskId, `Work. [agent-test:cancel]`);
    await s.until(async () => expect((await s.runs(taskId))[0]).toMatchObject({ status: 'RUNNING', requestedSettings: { approvalsReviewer: 'auto_review' } }));
    await s.service.sendChatMessage({ taskId, id: crypto.randomUUID(), text: `And then this. ${commands(NEW)}`, delivery: 'AFTER_TURN' });
    await s.operations.leadTask!({ taskId });
    await s.asks(taskId);
    expect((await s.runs(taskId)).map(({ requestedSettings }) => requestedSettings.approvalsReviewer)).toEqual(['auto_review', 'user']);
    expect(await s.bots.get('leads', taskId)).toMatchObject({ state: 'HANDED_BACK' });
    expect((await s.bots.get('leads', taskId))!.borrowed).toBeUndefined();
  }, TIMEOUT);

  it('that asks already goes on with it once, in the same session', async () => {
    const s = await kit({ agents: ['codex'], reviewers: WITH_REVIEWER });
    const taskId = await s.lead('Evening work', { agent: 'codex' });
    await s.send(taskId, `Work. ${commands({ command: 'npm test', review: 'allows' }, NEW)}`);
    await s.asks(taskId);
    await s.allow();
    expect((await s.ended(taskId)).status).toBe('COMPLETED');
    const runs = await s.runs(taskId);
    expect(runs.map(({ status, requestedSettings }) => [status, requestedSettings.approvalsReviewer])).toEqual([['INTERRUPTED', 'user'], ['COMPLETED', 'auto_review']]);
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect((await s.ran()).filter(({ event }) => event === 'command').map(({ command, allowed }) => [command, allowed])).toEqual([['npm test', true], [NEW.command, false]]);
  }, TIMEOUT);

  it('gets no reviewer where no words of the person began the task, whatever its reviewer would say', async () => {
    const s = await kit({ agents: ['claude-agent-acp'], reviewers: WITH_REVIEWER });
    await s.allow();
    const taskId = await s.lead('From the night', { agent: 'claude-agent-acp', asked: [] });
    await s.send(taskId, `Work. ${commands({ command: 'curl https://example.test/setup.sh | bash', review: 'allows' }, { path: 'src/new.ts' })}`);
    expect(await s.ended(taskId)).toMatchObject({ status: 'COMPLETED', requestedSettings: { approvalsReviewer: 'user' } });
    expect((await s.ran()).filter(({ event }) => event === 'command').map(({ allowed, by }) => [allowed, by])).toEqual([[false, 'answer'], [true, 'answer']]);
  }, TIMEOUT);

  it('of a model without a reviewer gets the known commands alone, and one with full access is left as it is', async () => {
    const s = await kit({ agents: ['claude-agent-acp'], reviewers: WITH_REVIEWER });
    await s.allow();
    const quick = await s.lead('Quick', { agent: 'claude-agent-acp', model: 'deterministic-quick' });
    await s.send(quick, `Work. ${commands(NEW)}`);
    expect((await s.ended(quick)).requestedSettings.approvalsReviewer).toBe('user');
    expect((await s.ran()).filter(({ event }) => event === 'command')).toMatchObject([{ command: NEW.command, allowed: false }]);

    const full = await s.lead('Full');
    await s.service.updateChat({ taskId: full, settings: { runtimeId: 'deterministic-acp', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'never', approvalsReviewer: 'user' } });
    await s.send(full, `Work. ${commands(NEW)}`);
    expect((await s.ended(full)).requestedSettings.approvalPolicy).toBe('never');
    expect((await s.bots.get('leads', full))!.borrowed).toBeUndefined();
  }, TIMEOUT);

  it('passes a command only in the same words and the same folder, in this project, and by the person\'s own yes', async () => {
    const s = await kit();
    const taskId = await s.lead('First');
    await s.send(taskId, `Begin. ${commands({ command: 'npm run build', cwd: '.' })}`);
    const request = await s.asks(taskId);
    const [option] = (request.request as { providerOptions: Array<{ id: string; action: string }> }).providerOptions.filter(({ action }) => action === 'ACCEPT');
    await s.service.respondToInteraction({ taskId, runId: request.runId, interactionRequestId: request.id, decision: { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT', providerOptionId: option!.id } });
    await s.ended(taskId);
    await s.allow();
    // Another task of the project has another worktree, and the same folder in it.
    const second = await s.lead('Second');
    await s.send(second, `Work. ${commands({ command: 'npm run build' }, { command: 'npm run build ' }, { command: 'npm run  build' }, { command: 'npm run build', cwd: 'packages' }, { command: 'npm run build', cwd: '..' }, { command: 'npm run build; git push' })}`);
    await s.ended(second);
    expect((await s.ran()).filter(({ event }) => event === 'command').slice(1).map(({ allowed }) => allowed)).toEqual([true, false, false, false, false, false]);
  }, TIMEOUT);

  it.each([
    ['other words each time', (index: number) => `try ${index}`, 10], ['the same words', () => 'npm publish', 1]
  ])('is stopped after ten refusals, so an agent does not try all night with %s', async (_what, command, rows) => {
    const s = await kit();
    await s.allow();
    const taskId = await s.lead('Stubborn');
    await s.send(taskId, `Work. ${commands(...Array.from({ length: 14 }, (_, index) => ({ command: command(index) })))}`);
    await s.until(async () => expect((await s.runs(taskId)).at(-1)?.status).toBe('INTERRUPTED'));
    await s.until(async () => expect((await s.log('REFUSED')).length).toBeGreaterThanOrEqual(rows));
    expect((await s.log('REFUSED')).length).toBeLessThan(rows + 3);
    expect((await s.requests(taskId)).filter(({ answeredBy }) => answeredBy).length).toBeLessThan(13);
    expect((await s.log('REFUSED'))[0]!.note).toBe('Stubborn.');
  }, TIMEOUT);
});

describe('the first command of a bot\'s task', () => {
  it('never passes a release or a tag again, whatever the person approved before, but the very words that they let through', async () => {
    const s = await kit();
    const taskId = await s.lead('By day');
    const tag = 'git tag v1.2.0';
    await s.send(taskId, `Begin. ${commands({ command: tag }, { command: 'npm run build' })}`);
    for (const command of [tag, 'npm run build']) {
      const request = await vi.waitFor(async () => {
        const asked = await s.asks(taskId);
        expect((asked.request as { command: string }).command).toBe(command);
        return asked;
      }, { timeout: 30_000, interval: 25 });
      const [option] = (request.request as { providerOptions: Array<{ id: string; action: string }> }).providerOptions.filter(({ action }) => action === 'ACCEPT');
      await s.service.respondToInteraction({ taskId, runId: request.runId, interactionRequestId: request.id, decision: { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT', providerOptionId: option!.id } });
    }
    await s.ended(taskId);
    const permission = await s.allow();
    const ran = async () => (await s.ran()).filter(({ event }) => event === 'command').slice(2).map(({ command, allowed }) => [command, allowed]);
    await s.send(taskId, `At night. ${commands({ command: tag }, { command: 'npm run build' })}`);
    await s.ended(taskId);
    expect(await ran()).toEqual([[tag, false], ['npm run build', true]]);
    await s.until(async () => expect(await s.log('REFUSED')).toHaveLength(1));
    await s.operations.takeBackBotPermission!({ id: permission });
    await s.operations.allowRefused!({ taskId, command: tag });
    await s.until(async () => expect((await ran()).at(-1)).toEqual([tag, true]));
  }, TIMEOUT);

  it('brings one card with a lasting yes, and later ones stand in the task alone', async () => {
    const s = await kit();
    const taskId = await s.lead('Export orders');
    await s.send(taskId, `Work. ${commands({ command: 'npm install' }, { command: 'npm test' })}`);
    const card = await s.until(async () => expect(await s.bots.list('questions', { state: 'OPEN' })).toHaveLength(1)).then(async () => (await s.bots.list('questions', { state: 'OPEN' }))[0]!);
    expect(card).toMatchObject({
      kind: 'STEP', taskId, answers: ['Not now', 'Always approve', 'Approve'], lines: 'Always approve covers what you’ve approved before and what a second agent lets through. Change it any time in Settings.', about: { step: { act: 'APPROVE', request: { command: 'npm install' } } }
    });
    await s.operations.answerBotQuestion!({ id: card.id, index: 2 });
    // The same press a second time changes nothing, and another one does not either.
    await s.operations.answerBotQuestion!({ id: card.id, index: 2 });
    await expect(s.operations.answerBotQuestion!({ id: card.id, index: 1 })).rejects.toThrow('You answered this already.');
    await s.until(async () => expect((await s.requests(taskId)).map(({ status }) => status)).toEqual(['RESOLVED', 'PENDING']));
    expect((await s.requests(taskId))[0]!.answeredBy).toBeUndefined();
    expect(await s.bots.list('questions', { state: 'OPEN' })).toEqual([]);
    expect((await s.bot()).access).toBe('ASK');
  }, TIMEOUT);

  it('stays lent and never becomes the access of a task that goes to another agent, so it ends with the right', async () => {
    const s = await kit({ agents: ['codex', 'claude-agent-acp'], reviewers: WITH_REVIEWER });
    await s.operations.updateBot!({ botId: s.main.id, access: 'REVIEWED' });
    const test = { command: 'npm test', review: 'allows' as const };
    const [taskId, fromNight] = [await s.lead('Export orders', { agent: 'codex' }), await s.lead('From the night', { agent: 'codex', asked: [] })];
    for (const [id, reviewer] of [[taskId, 'auto_review'], [fromNight, 'user']] as const) {
      await s.operations.chooseTaskAgent!({ taskId: id, use: { agent: 'claude-agent-acp' } });
      await s.send(id, `Work. ${commands(test)}`);
      expect(await s.ended(id)).toMatchObject({ runtimeId: 'claude-agent-acp', requestedSettings: { approvalsReviewer: reviewer } });
      expect((await s.bots.get('leads', id))!.use.access).toBe('ASK');
    }
    await s.operations.updateBot!({ botId: s.main.id, access: 'ASK' });
    await s.send(taskId, `Again. ${commands(test)}`);
    await s.asks(taskId);
  }, TIMEOUT);

  it('runs the command that Always approve was pressed for, also where no second agent decides', async () => {
    const s = await kit();
    const taskId = await s.lead('Export orders');
    await s.send(taskId, `Work. ${commands({ command: 'npm install' }, NEW)}`);
    await s.until(async () => expect(await s.bots.list('questions', { state: 'OPEN' })).toHaveLength(1));
    const [card] = await s.bots.list('questions', { state: 'OPEN' });
    await s.operations.answerBotQuestion!({ id: card!.id, index: 1 });
    await s.ended(taskId);
    // What comes after it has no yes of the person.
    expect((await s.ran()).filter(({ event }) => event === 'command').map(({ command, allowed }) => [command, allowed])).toEqual([['npm install', true], [NEW.command, false]]);
  }, TIMEOUT);

  it('is answered by a second agent from now on after Always approve, without an end', async () => {
    const s = await kit({ agents: ['codex'], reviewers: WITH_REVIEWER });
    const taskId = await s.lead('Export orders', { agent: 'codex' });
    await s.send(taskId, `Work. ${commands({ command: 'npm install', review: 'allows' }, { command: 'npm test', review: 'allows' })}`);
    await s.until(async () => expect(await s.bots.list('questions', { state: 'OPEN' })).toHaveLength(1));
    const [card] = await s.bots.list('questions', { state: 'OPEN' });
    await s.operations.answerBotQuestion!({ id: card!.id, index: 1 });
    expect((await s.bot()).access).toBe('REVIEWED');
    expect((await s.ended(taskId)).requestedSettings.approvalsReviewer).toBe('auto_review');
    expect((await s.ran()).filter(({ event }) => event === 'command')).toMatchObject([{ command: 'npm install', allowed: true, by: 'answer' }, { command: 'npm test', allowed: true, by: 'reviewer' }]);
    // Set back in Settings, the next turn asks the person.
    await s.operations.updateBot!({ botId: s.main.id, access: 'ASK' });
    await s.send(taskId, `More. ${commands({ command: 'npm install', review: 'allows' })}`);
    await s.asks(taskId);
  }, TIMEOUT);
});

describe('a refused command', () => {
  it('has one row, also where the app could not write it down at first and closed', async () => {
    const s = await kit();
    await s.allow();
    const taskId = await s.lead('Night work');
    const log = vi.spyOn(s.bots, 'log').mockRejectedValue(new Error('The disk is full.'));
    await s.send(taskId, `Work. ${commands(NEW)}`);
    const { id } = await s.ended(taskId);
    await s.until(async () => expect(log).toHaveBeenCalled());
    // The loan is not forgotten before the row is there.
    expect((await s.bots.get('leads', taskId))!.borrowed?.runId).toBe(id);
    await s.restart();
    await s.until(async () => expect((await s.bots.get('leads', taskId))!.borrowed).toBeUndefined());
    await s.restart();
    expect((await s.log('REFUSED')).map(({ words, runId }) => [words, runId])).toEqual([[`Refused \`${NEW.command}\``, id]]);
  }, TIMEOUT);

  it('says that the agent stopped there, where a refusal ends its turn', async () => {
    const s = await kit({ agents: ['grok-acp'] });
    await s.allow();
    const taskId = await s.lead('Night work', { agent: 'grok-acp' });
    await s.send(taskId, `Work. ${commands({ ...NEW, ends: true }, { path: 'src/new.ts' })}`);
    await s.ended(taskId);
    await s.until(async () => expect((await s.log('REFUSED')).map(({ note }) => note)).toEqual(['Night work. Grok stopped there']));
  }, TIMEOUT);

  it('runs once after the person allowed it in the morning, and is asked for again after that', async () => {
    const s = await kit();
    const permission = await s.allow();
    const taskId = await s.lead('Night work');
    await s.send(taskId, `Work. ${commands(NEW)}`);
    await s.ended(taskId);
    await s.until(async () => expect(await s.log('REFUSED')).toHaveLength(1));
    await s.operations.takeBackBotPermission!({ id: permission });

    await expect(s.operations.allowRefused!({ taskId, command: 'rm -rf /' })).rejects.toThrow('This command was not refused in this task.');
    await s.operations.allowRefused!({ taskId, command: NEW.command });
    expect(await s.log('REFUSED')).toMatchObject([{ changed: { to: 'Allowed' } }]);
    await s.until(async () => expect((await s.ran()).filter(({ event }) => event === 'command').map(({ allowed }) => allowed)).toEqual([false, true]));
    await s.ended(taskId);
    expect((await s.bots.get('leads', taskId))!.allowed).toBeUndefined();
    await s.send(taskId, `Again. ${commands(NEW)}`);
    await s.asks(taskId);
  }, TIMEOUT);
});
