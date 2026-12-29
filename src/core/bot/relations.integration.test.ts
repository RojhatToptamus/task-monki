import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }, 60_000);
const TIMEOUT = 90_000;

describe('a bot and a task', () => {
  it('part as the person takes it over: nothing of the bot goes out any more, and it hears of it once', async () => {
    const s = await openToolKit(cleanups);
    const task = await s.led('Export orders', '[agent-test:cancel] Work.');
    const run = async () => (await s.tasks.snapshot()).runs.find(({ taskId }) => taskId === task.task.id);
    await vi.waitFor(async () => expect((await run())?.status).toBe('RUNNING'), s.WAIT);
    await s.ask('Add the date and ask me.', [
      calls('write_to_task', { task: task.ref, message: 'Add the date.' }), calls('ask_person', { question: 'Which date?', answers: ['Order date', 'Payment date'], task: task.ref, then: [{ do: 'WRITE', message: 'Order date.' }, { do: 'TELL_BOT' }] })
    ]);
    await s.bots.save('leads', { ...await task.lead(), deliver: { through: 'PUSH', change: 'change-1', at: new Date().toISOString() } });

    await s.service.bots!.operations.leadTask!({ taskId: task.task.id });
    const lead = await task.lead();
    expect([lead.state, lead.deliver]).toEqual(['HANDED_BACK', undefined]);
    expect((await s.bots.list('questions')).map(({ state }) => state)).toEqual(['WITHDRAWN']);
    expect((await s.service.getTaskDetail(task.task.id)).chatMessages.map(({ id }) => id)).toEqual([lead.startMessageId]);
    // The turn under way is the person's to stop.
    expect((await run())?.status).toBe('RUNNING');
    const { said } = await s.ask('And?', [calls('write_to_task', { task: task.ref, message: 'Go on.' }), calls('stop_task', { task: task.ref, reason: 'No use' })]);
    for (const answer of said) expect(answer).toMatch(/^You don't lead this task\./u);
    const blocks = (await s.log()).filter(({ event }) => event === 'turn').map((entry) => entry.blocks.join('\n'));
    expect(blocks.filter((text) => text.includes(`The person took over [[task:${task.ref}]] "Export orders". It is theirs now.`))).toHaveLength(1);

    // It comes back to a bot of the person's choice, which reads first and keeps the agent that the person has there.
    await s.service.bots!.operations.leadTask!({ taskId: task.task.id, botId: s.main.id });
    expect(await task.lead()).toMatchObject({ state: 'LEADS', botId: s.main.id });
    await vi.waitFor(async () => {
      const { chatMessages } = await s.service.getTaskDetail(s.main.taskId);
      expect(chatMessages.at(-1)?.wake).toMatchObject({ taskIds: [task.task.id], notices: [expect.stringContaining('The person gave you [[task:t1]] "Export orders"')] });
    }, s.WAIT);
  }, TIMEOUT);

  it('have one lead, also where another bot gets the task, and a task that the person began keeps their agent', async () => {
    const s = await openToolKit(cleanups);
    const own = await s.service.createTask({ title: 'My own', prompt: 'My own', repositoryId: s.repository.id });
    const lead = s.service.bots!.operations.leadTask!;
    await lead({ taskId: own.id, botId: s.main.id });
    expect(await s.bots.get('leads', own.id)).toMatchObject({ botId: s.main.id, use: { by: 'PERSON', agent: 'deterministic-acp' } });
    const { said } = await s.ask('Give it to Codex.', [calls('set_agent', { task: 'My own', use: { agent: 'codex', why: 'Better' }, handover: 'Go on.' })]);
    expect(said).toEqual(['The person chose deterministic-acp for this. Ask them.']);
    // Nobody wrote in it yet, and the app sends nothing in the person's place.
    await s.restart();
    expect((await s.service.getTaskDetail(own.id)).chatMessages).toEqual([]);

    const { botId } = await s.service.bots!.operations.createBot!({ name: 'Issues', character: 'triage', purpose: 'Read issues.' });
    await s.service.bots!.operations.leadTask!({ taskId: own.id, botId });
    expect((await s.bots.list('leads')).map((entry) => [entry.taskId, entry.botId, entry.state])).toEqual([[own.id, botId, 'LEADS']]);
    await s.service.bots!.operations.updateBot!({ botId, state: 'OFF' });
    await expect(s.service.bots!.operations.leadTask!({ taskId: (await s.service.createTask({ title: 'Two', prompt: 'Two', repositoryId: s.repository.id })).id, botId })).rejects.toThrow('Issues is off.');
  }, TIMEOUT);
});

describe('a task that waits for another', () => {
  it('has its brief and no agent until the first is done, also after a restart, and waits for nothing that will never end', async () => {
    const s = await openToolKit(cleanups);
    const first = await s.led('Export orders', 'Look. [agent-test:answer]');
    await first.first();
    const second = await s.led('Email the export', 'Send it. [agent-test:answer]', { after: first.ref });
    expect(await second.lead()).toMatchObject({ afterTaskId: first.task.id });
    await s.restart();
    expect((await s.service.getTaskDetail(second.task.id)).chatMessages).toEqual([]);
    const { work } = (await s.service.bots!.operations.getBot!({ botId: s.main.id }))!;
    expect(work.next).toMatchObject([{ taskId: second.task.id, stage: 'WAITS_FOR_TASK', after: { taskId: first.task.id } }]);
    const { said } = await s.wake('News.', [calls('write_to_task', { task: second.ref, message: 'Begin.' })]);
    expect(said[0]).toMatch(/^This task waits for another one/u);

    await s.service.transitionTask({ taskId: first.task.id, toPhase: 'ARCHIVED' });
    const { said: gone } = await s.ask('One more after it.', [calls('start_task', { project: 'p1', title: 'Third', brief: 'Third.', kind: 'Logic', after: 'Export orders' })]);
    expect(gone).toEqual(['The task in after will not be finished. Leave after out, or wait for another one.']);
    // The person's first word begins it at once.
    const { id } = await s.service.sendChatMessage({ taskId: second.task.id, id: randomUUID(), text: 'Begin now. [agent-test:answer]' });
    expect((await s.settled(second.task.id, id)).status).toBe('COMPLETED');
  }, TIMEOUT);
});

describe('several agents and one question', () => {
  it('each get the same words in a chat that changes nothing, and none hears of the others', async () => {
    const s = await openToolKit(cleanups, { agents: ['grok-acp', 'opencode'] });
    const input = { question: 'Is a CSV or an XLSX better for an accountant? [agent-test:answer]', of: [{ agent: 'grok', why: 'Knows data' }, { agent: 'opencode', why: 'Another view' }], project: 'repository' } as const;
    const asked = calls('ask_agents', { ...input, of: [...input.of] }, 'call-1');
    const { said } = await s.ask('What do they think?', [asked, asked]);
    expect(said[0]).toMatch(/^Asked: \[\[task:t1\]\] Grok, \[\[task:t2\]\] OpenCode\. None of them hears of the others\./u);
    expect(said[1]).toBe(said[0]);
    // The person sees one question, and none of its chats is work of theirs.
    const work = async () => (await s.service.bots!.operations.listBots!())!.find(({ id }) => id === s.main.id)!.work;
    const leads = await s.bots.list('leads');
    const ids = leads.map(({ taskId }) => taskId).sort();
    const during = await work();
    expect([...during.needs, ...during.now].map(({ answers }) => answers?.of)).toEqual([2]);
    expect([...during.asked].sort()).toEqual(ids);
    expect(leads.map(({ use, kind, state }) => [use.agent, use.access, kind, state])).toEqual([['grok-acp', 'READ', 'Research', 'LEADS'], ['opencode', 'READ', 'Research', 'LEADS']]);
    const { tasks } = await s.tasks.snapshot();
    for (const { taskId, startMessageId } of leads) {
      expect(tasks.find(({ id }) => id === taskId)).toMatchObject({ kind: 'TALK', repositoryId: s.repository.id });
      expect(await s.settled(taskId, startMessageId)).toMatchObject({ mode: 'ANALYSIS', status: 'COMPLETED' });
    }
    const got = (await s.log()).filter(({ event }) => event === 'turn').map(({ blocks }) => blocks.join('\n')).filter((text) => text.includes('"Monki" asks you this for the person.'));
    expect(got).toHaveLength(2);
    for (const text of got) expect(text).not.toMatch(/Do only this task|Grok|OpenCode|Another view/u);
    // It counts as nothing that got done, and a chat in which the person writes is theirs.
    for (const lead of leads) await s.bots.save('leads', { ...lead, state: 'ENDED' });
    expect(await work()).toMatchObject({ needs: [], now: [], today: [], asked: expect.arrayContaining(ids) });
    const { id } = await s.service.sendChatMessage({ taskId: ids[0]!, id: randomUUID(), text: 'And for a tax office? [agent-test:answer]' });
    await s.settled(ids[0]!, id);
    expect(await work()).toMatchObject({ today: [], asked: [ids[1]] });
  }, TIMEOUT);
});

describe('a task and its side chat', () => {
  it('stay apart for the bot: what the person asks beside the work is theirs', async () => {
    const s = await openToolKit(cleanups);
    const task = await s.led('Export orders');
    await task.first();
    const chatId = randomUUID();
    const { id } = await s.service.sendChatMessage({ taskId: task.task.id, chatId, side: 'SIDE', id: randomUUID(), text: 'A private thought about lemons. [agent-test:answer]' });
    await vi.waitFor(async () => expect((await s.service.getTaskDetail(task.task.id)).chatMessages.find((message) => message.id === id)?.state).toBe('READ'), s.WAIT);
    const { said } = await s.ask('What was said there?', [calls('read_task', { task: task.ref, part: 'chat' }), calls('read_task', { task: task.ref, part: 'summary' }), calls('recall', { words: 'lemons thought' })]);
    expect(said[0]).toContain('1. Monki, for the person, ');
    expect(said.join('\n')).not.toContain('lemons');
  }, TIMEOUT);
});
