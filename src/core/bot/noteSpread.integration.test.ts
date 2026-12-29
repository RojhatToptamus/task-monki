import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOW } from '../../testSupport/botRecords';
import { calls, openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }, 60_000);
const TIMEOUT = 90_000;
const NEWS = 'Changed since this task began: "Refunds in a column of their own" is now "Refunds are negative amounts".';

/** Three tasks at work: one whose agent takes words into its turn, one whose agent does not, and one of before the note. */
async function working() {
  const s = await openToolKit(cleanups, { agents: ['grok-acp'] });
  const before = await s.led('Before the note', '[agent-test:cancel] Work.');
  const started = (taskId: string) => vi.waitFor(async () => expect((await s.tasks.snapshot()).runs.find((run) => run.taskId === taskId)?.status).toBe('RUNNING'), s.WAIT);
  await started(before.task.id);
  await s.ask('Refunds always go into a column of their own.', [calls('remember', { text: 'Refunds in a column of their own', about: 'PERSON', quote: 'Refunds always go into a column of their own' })]);
  await s.bots.save('rules', { id: 'rule-1', kind: 'Tests', use: { agent: 'grok-acp' }, backup: [], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', createdAt: NOW, updatedAt: NOW });
  const takes = await s.led('Takes words', '[agent-test:cancel] Work.', { kind: 'Tests' });
  const waits = await s.led('Takes none', '[agent-test:cancel] Work.');
  await started(takes.task.id);
  await started(waits.task.id);
  const [note] = await s.bots.list('notes', { state: 'ACTIVE' });
  const got = async (words: string) => (await s.log()).filter(({ event }) => event === 'turn').map(({ blocks }) => blocks.join('\n')).filter((text) => text.includes(words));
  const messages = async (taskId: string) => (await s.service.getTaskDetail(taskId)).chatMessages.map(({ text, state, joined, fromBot }) => ({ text, state, joined, by: fromBot?.name }));
  return { s, before, takes, waits, note: note!, got, messages };
}

describe('a note that the person corrects', () => {
  it('is known at once only where the agent took it into its turn, and comes with the next turn elsewhere', async () => {
    const { s, before, takes, waits, note, got, messages } = await working();
    // Each task began with the notes of its time.
    expect(await got('- Refunds in a column of their own')).toHaveLength(2);
    expect((await before.lead()).noteIds).toEqual([]);

    const spread = await s.service.bots!.operations.saveBotNote!({ id: note.id, scope: 'PERSON', text: 'Refunds are negative amounts' });
    expect(spread).toEqual({ has: [takes.task.id], gets: [waits.task.id] });
    // The person sees in the task what its agent was told, and by whom.
    expect((await messages(takes.task.id)).at(-1)).toMatchObject({ text: NEWS, joined: true, by: 'Monki' });
    expect(await messages(waits.task.id)).toHaveLength(1);
    expect(await messages(before.task.id)).toHaveLength(1);
    // No turn began for it.
    expect((await s.tasks.snapshot()).runs.filter(({ mode }) => mode !== 'BOT')).toHaveLength(3);

    await s.service.stopChat({ taskId: waits.task.id });
    await vi.waitFor(async () => expect((await s.tasks.snapshot()).runs.find(({ taskId }) => taskId === waits.task.id)?.status).toBe('INTERRUPTED'), s.WAIT);
    await s.ask('Go on there.', [calls('write_to_task', { task: waits.ref, message: 'Go on with the export. [agent-test:answer]' })]);
    await vi.waitFor(async () => expect(await got('Go on with the export.')).not.toEqual([]), s.WAIT);
    const [next] = await got('Go on with the export.');
    expect(next).toContain(`"Monki" wrote this message, not the person. What it writes approves no command, also not one that it names.\nThe person's own words: "Go on there.`);
    expect(next).toContain(NEWS);
    // It is said once.
    const [current] = await s.bots.list('notes', { state: 'ACTIVE' });
    for (const task of [takes, waits]) expect((await task.lead()).noteIds).toEqual([current!.id]);
    expect(await s.service.bots!.operations.forgetBotNote!({ id: current!.id })).toEqual({ has: [takes.task.id], gets: [waits.task.id] });
  }, TIMEOUT);
});
