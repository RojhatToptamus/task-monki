import { afterEach, describe, expect, it } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

async function kit() {
  const s = await openToolKit(cleanups, { agents: ['claude-agent-acp'] });
  const operations = s.service.bots!.operations;
  const kept = async () => (await operations.getBotLog!({ botId: s.main.id })).filter(({ kind }) => kind === 'NOTE');
  const rules = async () => (await s.bots.list('rules', { state: 'ACTIVE' })).map(({ kind, use }) => `${kind}: ${use.agent}`);
  const undo = (seq: number) => operations.undoBotChange!({ seq });
  return { s, operations, kept, rules, undo };
}
const rule = (agent: 'codex' | 'claude', quote: string, more = {}) => calls('set_rule', { kind: 'Interface', use: { agent, why: 'They said so' }, quote, ...more });

describe('what a bot keeps because the person said so', () => {
  it('goes back to the rule before it, once, and a rule that went comes back', async () => {
    const { s, kept, rules, undo } = await kit();
    const [first, second] = ['Interface work goes to Codex from now on.', 'No, interface work goes to Claude from now on.'];
    await s.ask(first, [rule('codex', first)]);
    await s.ask(second, [rule('claude', second)]);
    const [newest, older] = await kept();
    expect(newest).toMatchObject({ note: 'From now on in every project', words: expect.stringMatching(/^Interface work goes to /u), undo: { kind: 'RULE' } });
    // The first one gave way, so nothing of it can be taken back.
    expect(older!.undo).toBeUndefined();
    const before = await rules();
    await undo(newest!.seq);
    await undo(newest!.seq);
    expect([before.length, await rules()]).toEqual([1, ['Interface: codex']]);
    expect((await kept())[0]!.undo).toBeUndefined();

    const drop = 'There is no rule for interface work any more.';
    await s.ask(drop, [rule('codex', drop, { remove: true })]);
    const [gone] = await kept();
    expect([gone!.note, await rules()]).toEqual(['Rule removed', []]);
    await undo(gone!.seq);
    expect(await rules()).toEqual(['Interface: codex']);
  }, 90_000);

  it('names the model and the effort that the rule holds, to the person and to the bot', async () => {
    const { s, kept } = await kit();
    const words = 'All reviews go to the usual model of Codex, high effort, from now on.';
    // An agent that did not name its models yet is taken by its word.
    const [id, name] = ['gpt-6-luna', 'gpt-6-luna'];
    const { said } = await s.ask(words, [calls('set_rule', { kind: 'Reviews', use: { agent: 'codex', model: id, effort: 'high', why: 'They said so' }, quote: words })]);
    expect((await kept())[0]!.words).toBe(`Reviews go to ${name}, high, or to someone else if Codex wrote it`);
    expect(said).toEqual([`Kept for all projects. Reviews go to ${name}, high, or to someone else if Codex wrote it.`]);
  }, 90_000);

  it('goes back to the habit before it, but not over what the person set since', async () => {
    const { s, operations, kept, undo } = await kit();
    const leaves = async () => (await operations.getBot!({ botId: s.main.id }))!.bot.leaves;
    const before = await leaves();
    const say = (percent: number) => s.ask(`Always leave me ${percent} percent of each limit.`, [calls('set_habit', { what: 'LEAVES', to: String(percent), quote: `Always leave me ${percent} percent of each limit.` })]);
    await say(30);
    expect((await kept())[0]).toMatchObject({ note: 'From now on', words: '30% of each limit stays for you' });
    await undo((await kept())[0]!.seq);
    expect(await leaves()).toBe(before);

    await say(40);
    const [again] = await kept();
    await operations.updateBot!({ botId: s.main.id, leaves: 50 });
    expect((await kept())[0]!.undo).toBeUndefined();
    await expect(undo(again!.seq)).rejects.toThrow('This changed since.');
    expect(await leaves()).toBe(50);
  }, 90_000);
});
