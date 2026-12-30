import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_ID } from '../../../testSupport/agentCatalog';
import { makeBotReading, makeWorkRow, minutes } from '../../../testSupport/botRecords';
import { chatEntry, renderChats } from '../../../testSupport/chatsPageKit';
import { chatAgents } from '../../../testSupport/chatTestKit';
import { formatClock } from '../../model/bot/botTime';
import { pieces } from '../../parts/piece';

beforeEach(() => window.localStorage.clear());

const opus = { agent: 'claude-agent-acp', model: 'opus-5.6', access: 'ASK', by: 'RULE', why: 'Your rule for interface work', since: minutes(0) } as const;
const work = {
  needs: [makeWorkRow('range', 'Date range', { stage: 'ASKS', running: undefined, asks: 'How should refunds show up?' })],
  now: [makeWorkRow('limit', 'Order numbers', { stage: 'LIMIT', running: undefined, step: undefined }), makeWorkRow('csv', 'Export orders'), makeWorkRow('page', 'Landing page', { use: opus, step: 'Reading Hero.tsx' })],
  next: [makeWorkRow('monthly', 'Monthly export', { stage: 'WAITS_FOR_TASK', running: undefined, after: { taskId: 'mail', title: 'Email the export' } }), makeWorkRow('mail', 'Email the export', { stage: 'WAITS_FOR_TASK', running: undefined, after: { taskId: 'csv', title: 'Export orders' } })],
  today: [makeWorkRow('old', 'Smaller pictures', { stage: 'MERGED', running: undefined })]
};
const question = { id: 'question-1', botId: 'bot-1', taskId: 'range', waits: [], kind: 'QUESTION' as const, words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], state: 'OPEN' as const, createdAt: minutes(0), updatedAt: minutes(0) };
const monki = makeBotReading({ work, presence: 'asks', page: { questions: [question] } });
const chats = ['range', 'limit', 'csv', 'page', 'monthly', 'mail', 'old'].map((id) => chatEntry(id, id, { state: 'NEEDS_PERSON' })).concat(chatEntry('talk-1', 'Monki', { kind: 'TALK' }), chatEntry('own', 'Pricing page wording'));

const rows = () => [...document.querySelectorAll<HTMLButtonElement>(pieces('list-row'))];
const said = () => rows().map((row) => (row.getAttribute('aria-label') ?? row.textContent)!.replace(/\. (?:Now|\d+ \w+)$/u, ''));

describe('the bots over the chats', () => {
  it('say who needs the person, who works and what waits, in this order, and a led task stands nowhere else', async () => {
    renderChats({ bots: [monki], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    expect(said()).toEqual([
      'Monki. 1 needs you, 2 working', 'Date range. Needs you: How should refunds show up?', 'Export orders. Codex, running npm test', '2 wait for Export orders', 'Landing page. Opus, reading Hero.tsx', 'Order numbers. Waits for Codex',
      'Pricing page wording'
    ]);
    const bot = within(screen.getByRole('region', { name: 'Monki' }));
    // What waits for a task, also behind another one, is one line under it.
    fireEvent.click(bot.getByRole('button', { name: '2 wait for Export orders' }));
    expect(said().slice(3, 6)).toEqual(['2 wait for Export orders', 'Monthly export. After Email the export', 'Email the export. After Export orders']);
    fireEvent.click(bot.getByRole('button', { name: /^Done today/u }));
    expect(said()).toContain('Smaller pictures. Merged');
  });

  // Catches a question to three agents that fills the list with three chats of one name, for days.
  it('show a question to several agents once while they answer, and never among the chats', async () => {
    const asked = ['csv', 'page', 'mail'];
    const question = (open: string[]) => makeWorkRow('csv', 'CSV or XLSX?', { answers: { of: 3, open, running: open.length } });
    const { update } = renderChats({ bots: [makeBotReading({ work: { now: [question(asked)], asked } })], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    expect(said().filter((words) => /CSV|^csv|^page|^mail/u.test(words))).toEqual(['CSV or XLSX?. Asked 3 agents']);
    await update({ bots: [makeBotReading({ work: { now: [question(['page'])], asked } })] });
    await waitFor(() => expect(said()).toContain('CSV or XLSX?. 2 of 3 answered'));
    await update({ bots: [makeBotReading({ work: { now: [{ ...question([]), stage: 'DONE' }], asked } })] });
    await waitFor(() => expect(said()).toContain('CSV or XLSX?. 3 of 3 answered'));
    await update({ bots: [makeBotReading({ work: { asked } })] });
    await waitFor(() => expect(said().filter((words) => /CSV|^csv|^page|^mail|done/u.test(words))).toEqual([]));
  });

  // A sign on good news, or on work that goes on, takes the meaning from the one on a question.
  it('give a sign only to what the person alone can answer and to what failed, and a word to all else', async () => {
    const needs = [
      makeWorkRow('range', 'Date range', { stage: 'ASKS', running: undefined, asks: 'How should refunds show up?' }), makeWorkRow('page', 'Landing page', { stage: 'CAN_MERGE', running: undefined }),
      makeWorkRow('mail', 'Email the export', { stage: 'CHECKS_FAILED', running: undefined })
    ];
    renderChats({ bots: [makeBotReading({ work: { needs, now: [makeWorkRow('csv', 'Export orders')] }, presence: 'asks' })], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    const shown = rows().slice(1, 5).map((row) => [row.textContent, within(row).queryByRole('img')?.getAttribute('aria-label')]);
    expect(shown).toEqual([['Date rangeHow should refunds show up?', 'Needs you'], ['Landing pageReady to merge', undefined], ['Email the exportChecks failed', 'Failed'], ['Export ordersWorking', undefined]]);
  });

  it('say since when an agent gives no sign', async () => {
    const quietSince = minutes(-20);
    const now = [makeWorkRow('csv', 'Export orders', { stage: 'STUCK', quietSince }), makeWorkRow('page', 'Landing page', { stage: 'STUCK', use: opus })];
    renderChats({ bots: [makeBotReading({ work: { now } })], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    // One that goes in a circle gives signs, and is not called quiet.
    expect(said()).toEqual(expect.arrayContaining([`Export orders. Codex, quiet since ${formatClock(quietSince)}`, 'Landing page. Opus, stuck']));
  });

  it('name who works now until the next agent begins, and a branch that cannot merge as what it is', async () => {
    const now = [makeWorkRow('page', 'Landing page', { use: opus, works: { agent: 'codex' }, step: 'Reading Hero.tsx' })];
    const needs = [makeWorkRow('csv', 'Export orders', { stage: 'CAN_MERGE', running: undefined, unseen: true, collides: 'main' })];
    renderChats({ bots: [makeBotReading({ work: { needs, now } })], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    expect(said()).toEqual(expect.arrayContaining(['Landing page. Codex, then Opus', 'Export orders. Needs you: Conflicts with main']));
  });

  it('offer the models of an agent that names them only when asked, and say who chose this one', async () => {
    const discover = vi.fn(async () => undefined);
    const agents = chatAgents();
    for (const { preflight } of agents.runtimes) preflight.capabilities = { ...preflight.capabilities, modelCatalog: { ...preflight.capabilities.modelCatalog, activation: 'EXPLICIT' } };
    renderChats({ bots: [makeBotReading({ work: { now: [makeWorkRow('csv', 'Export orders')] } })], chats, agents: { ...agents, discover } }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    const row = rows().find((one) => one.getAttribute('aria-label')?.startsWith('Export orders'))!;
    act(() => row.focus());
    await act(async () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Steps for Export orders' }), { key: 'Enter' }); });
    // The one that works on it is read at once, and every other only for the person who asks.
    expect(discover).toHaveBeenCalledExactlyOnceWith('codex');
    expect(screen.getByRole('menu').textContent).toContain('Codex. Your default');
    await act(async () => { fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Agent and model' }), { key: 'ArrowRight' }); });
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Show the models of Claude' })); });
    expect(discover).toHaveBeenLastCalledWith(CLAUDE_ID);
    expect(screen.getByRole('menuitem', { name: 'Show the models of Claude' })).toBeTruthy();
  });

  it('lead to the question itself, which the row then asks no second time, and back from a task with one press', async () => {
    const { place } = renderChats({ bots: [monki], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    const press = (name: RegExp) => act(async () => { fireEvent.click(rows().find((row) => name.test(row.getAttribute('aria-label') ?? ''))!); });
    await press(/^Date range/u);
    expect(place()).toEqual({ taskId: 'talk-1' });
    expect(await screen.findByRole('region', { name: 'How should refunds show up?' })).toBeTruthy();
    await waitFor(() => expect(said()[1]).toBe('Date range. Needs you: Needs your answer'));
    await press(/^Export orders/u);
    expect(place()).toEqual({ taskId: 'csv' });
    await press(/^Monki/u);
    expect(place()).toEqual({ taskId: 'talk-1' });
  });

  it('are walked with the keys, together with the chats under them', async () => {
    const { place } = renderChats({ bots: [monki], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    rows()[0]!.focus();
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown']) fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.keyDown(document.body, { code: 'KeyA', ctrlKey: true, altKey: true });
    // The first that needs the person is the bot's question.
    expect(place()).toEqual({ taskId: 'talk-1' });
  });

  it('are reached with the key for what needs the person, also where the bot itself asks', async () => {
    const { place } = renderChats({ bots: [makeBotReading({ presence: 'asks' })], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    fireEvent.keyDown(document.body, { code: 'KeyA', ctrlKey: true, altKey: true });
    expect(place()).toEqual({ taskId: 'talk-1' });
  });

  it('keep every row in its place under the pointer, and say its new state there', async () => {
    const { update } = renderChats({ bots: [monki], chats }, { taskId: 'own' });
    await screen.findByRole('region', { name: 'Monki' });
    fireEvent.pointerEnter(screen.getByRole('navigation', { name: 'Chats' }));
    const asks = { ...work, needs: [work.needs[0]!, makeWorkRow('page', 'Landing page', { use: opus, stage: 'CAN_MERGE', running: undefined })], now: work.now.slice(0, 2) };
    await update({ bots: [makeBotReading({ work: asks, presence: 'asks' })] });
    await waitFor(() => expect(said().slice(1, 6)).toEqual(['Date range. Needs you: How should refunds show up?', 'Export orders. Codex, running npm test', '2 wait for Export orders', 'Landing page. Needs you: Ready to merge', 'Order numbers. Waits for Codex']));
    fireEvent.pointerLeave(screen.getByRole('navigation', { name: 'Chats' }));
    expect(said()[2]).toBe('Landing page. Needs you: Ready to merge');
  });

  it('show of a bot that is not open what needs the person and a few more', async () => {
    const many = Array.from({ length: 7 }, (_, index) => makeWorkRow(`task-${index}`, `Task ${index}`));
    renderChats({ bots: [makeBotReading({ work: { ...work, now: many, next: [] } })], chats: [chatEntry('own', 'Pricing page wording')] }, { taskId: 'own' });
    const bot = within(await screen.findByRole('region', { name: 'Monki' }));
    expect(said()).toHaveLength(1 + 1 + 4 + 1 + 1);
    fireEvent.click(bot.getByRole('button', { name: '3 more' }));
    expect(said()).toHaveLength(1 + 1 + 7 + 1);
  });
});
