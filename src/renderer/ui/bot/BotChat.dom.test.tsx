import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotAct, BotLogEntry, BotQuestion, BotStep } from '../../../shared/bot';
import type { RunRecord } from '../../../shared/contracts';
import { stepAnswers } from '../../../shared/botSteps';
import { mainChat } from '../../../shared/chat';
import { makeBot, makeBotReading, makeWorkRow, NOW } from '../../../testSupport/botRecords';
import { chatEntry, detailPage, renderChats } from '../../../testSupport/chatsPageKit';
import { makeChatMessage, makeRunRecord, makeTaskRecord } from '../../../testSupport/rendererRecords';
import { comingTime } from '../../model/formatting';
import { pieces } from '../../parts/piece';

beforeEach(() => window.localStorage.clear());

const run = (id: string, minute: number, overrides = {}) => makeRunRecord({ id, taskId: 'talk-1', chatId: 'talk-1', mode: 'ANALYSIS', status: 'COMPLETED', providerTurnId: id, startedAt: `2026-07-19T12:0${minute}:00.000Z`, ...overrides });
const wrote = (id: string, runId: string, text: string, order: number, overrides = {}) => makeChatMessage({ id, chatId: 'talk-1', taskId: 'talk-1', runId, order, text, createdAt: `2026-07-19T12:0${order}:00.000Z`, ...overrides });
const step = (act: BotStep['act'], id: string, state: BotStep['state'] = 'DONE'): BotStep => ({ at: NOW, act, state, about: [{ kind: id === 'repository-1' ? 'PROJECT' : 'TASK', id }] });
const line = (runId: string, steps: BotStep[]): BotLogEntry => ({ seq: 1, botId: 'bot-1', at: NOW, kind: 'TURN', words: 'kept', runId, steps });
const question: BotQuestion = {
  id: 'question-1', botId: 'bot-1', taskId: 'range', waits: ['range'], kind: 'QUESTION', words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], proposal: 0, state: 'OPEN', createdAt: NOW, updatedAt: NOW
};
const row = makeWorkRow('csv', 'Export orders');
const refs = [{ kind: 't' as const, number: 4, targetId: 'csv', givenAt: '2026-07-19T12:00:00.000Z' }];
const chats = [chatEntry('csv', 'Export orders'), chatEntry('talk-1', 'Monki', { kind: 'TALK' })];
const chat = () => within(screen.getByRole('region', { name: 'Chat with Monki' }));
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Monki' });

describe('a turn of a bot', () => {
  it('is one line that begins at once, grows with what really runs, and turns into what it did', async () => {
    const talks = { 'talk-1': { runs: [run('turn', 1, { status: 'RUNNING' })], chatMessages: [wrote('m1', 'turn', 'export the orders', 1)] } };
    const { update } = renderChats({ bots: [makeBotReading({ work: { now: [row] }, presence: 'thinking', page: { refs } })], chats, talks }, { taskId: 'talk-1' });
    expect(await screen.findByText('Thinking')).toBeTruthy();
    await update({ log: [line('turn', [step('READ', 'repository-1'), step('STARTED', 'csv', 'RUNS')])] });
    await waitFor(() => expect(chat().getByText('starting Export orders').parentElement!.textContent).toBe('Read storefront, starting Export orders'), { timeout: 2_000 });
    fireEvent.click(chat().getByRole('button', { name: 'What Monki did, 2 steps' }));
    expect(chat().getAllByRole('listitem').map((item) => item.textContent!.replace(/^\d+:\d+\s?[AP]?M?/u, ''))).toEqual(['Read storefront', 'Starting Export orders']);
    await update({ log: [line('turn', [step('READ', 'repository-1'), step('STARTED', 'csv')])], talks: { 'talk-1': { ...talks['talk-1'], runs: [run('turn', 1, { finalMessage: 'Codex is on [[task:t4]].' })] } } });
    // A screen reader hears it once, as it is in the end.
    await waitFor(() => expect(chat().getAllByRole('status').map((said) => said.textContent)).toContain('Started Export orders, read storefront'));
  });

  // Catches a bot that falls back to rest for a moment, between the message that is stored and the turn that begins with it.
  it('thinks from the moment that the message is stored', async () => {
    const stored = { ...wrote('m1', 'none', 'export the orders', 1, { state: 'WAITING' }), runId: undefined };
    renderChats({ bots: [makeBotReading({ presence: 'resting' })], chats, talks: { 'talk-1': { runs: [], chatMessages: [stored] } } }, { taskId: 'talk-1' });
    expect(await screen.findByText('Thinking')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('status').map((said) => said.textContent)).toContain('Monki is thinking'), { timeout: 4_000 });
  });

  it('names tasks by their present title as links that open in the same place, and never shows a reference or makes one of a guess', async () => {
    const answer = 'Codex is on [[task:t4]]. I also saw [[task:t9]] and [Export orders](task://csv).';
    const talks = { 'talk-1': { runs: [run('turn', 1, { finalMessage: answer })], chatMessages: [wrote('m1', 'turn', 'and?', 1)] } };
    const { place } = renderChats({ bots: [makeBotReading({ work: { now: [row] }, page: { refs } })], chats, talks }, { taskId: 'talk-1' });
    const link = await waitFor(() => chat().getByRole('button', { name: 'Export orders' }));
    expect(link.closest(pieces('prose'))!.textContent).toBe('Codex is on Export orders. I also saw a task that isn\'t there and Export orders.');
    fireEvent.click(link);
    expect(place()).toEqual({ taskId: 'csv' });
  });

  it('says once where the words begin that came while the person was away, until they write again', async () => {
    const wake = { wake: { notices: [], taskIds: [] } };
    const talks = (more: RunRecord[] = []) => ({ 'talk-1': {
      chats: [{ ...mainChat({ id: 'talk-1', createdAt: NOW }), readAt: '2026-07-19T12:01:45.000Z' }],
      runs: [run('asked', 1, { finalMessage: 'It runs.', endedAt: '2026-07-19T12:01:30.000Z' }), run('told', 2, { finalMessage: 'Told.', endedAt: '2026-07-19T12:02:30.000Z' }), ...more],
      chatMessages: [wrote('m1', 'asked', 'How is it?', 1), wrote('m2', 'told', 'Notice', 2, wake)]
    } });
    const said = [{ id: 'said', botId: 'bot-1', afterOrder: 2, at: '2026-07-19T12:02:00.000Z', text: 'The export is merged.', runId: 'told' }];
    const { update } = renderChats({ bots: [makeBotReading()], chats, talks: talks(), said }, { taskId: 'talk-1' });
    const line = await screen.findByText('New');
    expect(line.compareDocumentPosition(screen.getByText('The export is merged.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(screen.getByText('It runs.')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    await update({ talks: talks([run('next', 3, { status: 'RUNNING', endedAt: undefined })]) });
    await waitFor(() => expect(screen.queryByText('New')).toBeNull());
  });

  // Catches a chat that throws the person to its end each time that they come back from a task.
  it('stands where the person left the chat, once they come back', async () => {
    const tops = new WeakMap<Element, number>();
    const blocks = (inner: Element | null | undefined) => [...(inner?.children ?? [])].filter((child) => child.matches(pieces('chat-block')));
    const measures: Array<[string, PropertyDescriptor]> = [
      ['offsetTop', { get(this: HTMLElement) { return Math.max(0, blocks(this.parentElement).indexOf(this)) * 400; } }],
      ['offsetHeight', { get: () => 400 }], ['clientHeight', { get: () => 500 }],
      ['scrollHeight', { get: () => 2_000 }],
      ['scrollTop', { get(this: Element) { return tops.get(this) ?? 0; }, set(this: Element, top: number) { tops.set(this, Math.max(0, Math.min(top, 1_500))); } }]
    ];
    const before = measures.map(([name]) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const);
    for (const [name, how] of measures) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...how });
    try {
      const numbers = [1, 2, 3, 4, 5];
      const talks = { 'talk-1': { runs: numbers.map((number) => run(`turn-${number}`, number, { finalMessage: `Answer ${number}` })), chatMessages: numbers.map((number) => wrote(`m${number}`, `turn-${number}`, `Ask ${number}`, number)) } };
      renderChats({ bots: [makeBotReading({ work: { now: [row] } })], chats, talks }, { taskId: 'talk-1' });
      const thread = () => screen.getByRole('region', { name: 'Chat with Monki' });
      await screen.findByText('Answer 5');
      expect(thread().scrollTop).toBe(1_500);
      thread().scrollTop = 830;
      fireEvent.scroll(thread());
      const inList = (name: string) => [...document.querySelectorAll<HTMLElement>('nav [data-row]')].find((row) => row.textContent?.startsWith(name))!;
      fireEvent.click(inList('Export orders'));
      await waitFor(() => expect(screen.queryByText('Answer 5')).toBeNull());
      fireEvent.click(inList('Monki'));
      await screen.findByText('Answer 5');
      expect(thread().scrollTop).toBe(830);
    } finally {
      for (const [name, own] of before) {
        if (own) Object.defineProperty(HTMLElement.prototype, name, own);
        else Reflect.deleteProperty(HTMLElement.prototype, name);
      }
    }
  });

  it('that the app began shows what the bot told in it, and nothing at all where it told nothing', async () => {
    const wake = { wake: { notices: [], taskIds: [] } };
    const talks = { 'talk-1': {
      runs: [run('silent', 1, { finalMessage: 'Nothing to do.' }), run('told', 2, { finalMessage: 'I told them.' })],
      chatMessages: [wrote('m1', 'silent', 'Notice one', 1, wake), wrote('m2', 'told', 'Notice two', 2, wake)]
    } };
    renderChats({ bots: [makeBotReading()], chats, talks, said: [{ id: 'said', botId: 'bot-1', afterOrder: 2, at: NOW, text: 'The export is merged.', runId: 'told' }] }, { taskId: 'talk-1' });
    expect(await screen.findByText('The export is merged.')).toBeTruthy();
    expect(chat().queryByText(/Notice|Nothing to do|I told them/u)).toBeNull();
    expect(document.querySelectorAll('article')).toHaveLength(1);
  });

  it('that the app began with the answers of several agents shows each under the bot\'s own, and leads to its chat', async () => {
    const talks = { 'talk-1': { runs: [run('told', 1, { finalMessage: 'Told.' })], chatMessages: [wrote('m1', 'told', 'The answers', 1, { wake: { notices: [], taskIds: ['one', 'two', 'late'] } })] } };
    const answers = [['one', 'codex', 'On the server.'], ['two', 'grok-acp', 'In the page.'], ['old', 'opencode', 'Of another question.']].map(([taskId, agent, words]) => ({ taskId: taskId!, use: { agent: agent! }, words: words!, at: '2026-07-19T12:00:30.000Z' }));
    // This one was asked too, and answered after the bot spoke.
    answers.push({ taskId: 'late', use: { agent: 'claude-agent-acp' }, words: 'Too late.', at: '2026-07-19T12:09:00.000Z' });
    const { place } = renderChats({
      bots: [makeBotReading({ page: { answers } })], chats: [...chats, chatEntry('two', 'Where?', { kind: 'TALK' })], talks, said: [{ id: 'said', botId: 'bot-1', afterOrder: 1, at: NOW, text: 'They disagree.', runId: 'told' }]
    }, { taskId: 'talk-1' });
    await screen.findByText('They disagree.');
    const rows = within(chat().getByRole('list', { name: 'What each agent said' })).getAllByRole('button');
    expect(rows.map((row) => row.textContent!.replace(/\d+:\d+.*$/u, ''))).toEqual(['CodexOn the server.', 'GrokIn the page.']);
    fireEvent.click(rows[1]!);
    expect(place()).toEqual({ taskId: 'two' });
  });

  it('shows one answer: one in letters that the person does not write is held back, and the second stands in its place', async () => {
    const page = { bot: makeBot({ language: 'tr' }) };
    const bots = [makeBotReading({ page })];
    const now = () => new Date().toISOString();
    const [asked, first] = [wrote('m1', 'first', 'nerede kaldık?', 1), { finalMessage: '导出已经完成，没有剩下的工作。', endedAt: now() }];
    const again = wrote('m2', 'second', 'Again in Turkish', 2, { wake: { notices: [], taskIds: [], rewrites: 'first' } });
    const seen: string[] = [];
    const watcher = new MutationObserver(() => seen.push(document.body.textContent!));
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
    const talk = (runs: ReturnType<typeof run>[], chatMessages: ReturnType<typeof wrote>[]) => ({ talks: { 'talk-1': { runs, chatMessages } } });
    const { update } = renderChats({ bots, chats, ...talk([run('first', 1, first)], [asked]) }, { taskId: 'talk-1' });
    expect(await screen.findByText('Thinking')).toBeTruthy();
    await update(talk([run('first', 1, first), run('second', 2, { status: 'RUNNING' })], [asked, again]));
    expect(screen.getByText('Thinking')).toBeTruthy();
    await update(talk([run('first', 1, first), run('second', 2, { finalMessage: 'Dışa aktarma bitti.', endedAt: now() })], [asked, again]));
    expect(await screen.findByText('Dışa aktarma bitti.')).toBeTruthy();
    expect(document.querySelectorAll('article')).toHaveLength(1);
    watcher.disconnect();
    expect(seen.join('')).not.toMatch(/导出|Again in Turkish/u);
  });

  it('shows the first answer after all where the second brought no words', async () => {
    const answer = 'Экспорт готов.';
    const talks = { 'talk-1': {
      runs: [run('first', 1, { finalMessage: answer, endedAt: new Date().toISOString() }), run('second', 2, { status: 'FAILED' })],
      chatMessages: [wrote('m1', 'first', 'bitti mi?', 1), wrote('m2', 'second', 'Again in Turkish', 2, { wake: { notices: [], taskIds: [], rewrites: 'first' } })]
    } };
    renderChats({ bots: [makeBotReading({ page: { bot: makeBot({ language: 'tr' }) } })], chats, talks }, { taskId: 'talk-1' });
    expect(await screen.findByText(answer)).toBeTruthy();
  });

  it('that the person stopped says so in its line, and shows no plan of its agent', async () => {
    const plan = { id: 'plan-1', runId: 'turn', observedAt: NOW, steps: [{ step: 'Read the orders', status: 'IN_PROGRESS' }] };
    const talks = { 'talk-1': { runs: [run('turn', 1, { status: 'INTERRUPTED' })], chatMessages: [wrote('m1', 'turn', 'export the orders', 1)], agentPlanRevisions: [plan] as never } };
    renderChats({ bots: [makeBotReading({ page: { refs } })], chats, talks, log: [line('turn', [step('READ', 'repository-1')])] }, { taskId: 'talk-1' });
    expect(await screen.findByText('Read storefront, stopped', { selector: ':not([role=status])' })).toBeTruthy();
    expect(chat().queryByText(/Plan|Failed/u)).toBeNull();
  });

  it('lets what was stopped go on with one press, in its chat or else on its row, and says how many', async () => {
    const stopped = (id: string, title: string) => makeWorkRow(id, title, { stage: 'STOPPED', running: undefined, idle: true });
    const continueStopped = vi.fn(async () => undefined);
    const bots = [makeBotReading({ work: { now: [stopped('one', 'One'), stopped('two', 'Two')] } })];
    const { update } = renderChats({ bots, chats }, { taskId: 'talk-1' }, { continueStopped });
    expect(await screen.findByText('2 tasks stopped')).toBeTruthy();
    // Its chat has the button, so its row has none.
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: /^One\. Stopped/u }));
    await waitFor(() => expect(screen.queryByText('2 tasks stopped')).toBeNull());
    expect(screen.getByRole('button', { name: 'Monki. 2 stopped' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(continueStopped.mock.calls).toEqual([[{ botId: 'bot-1' }], [{ botId: 'bot-1' }]]));
    // While something goes on the row says that.
    await update({ bots: [makeBotReading({ work: { now: [stopped('one', 'One'), makeWorkRow('two', 'Two', {})] } })] });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull());
  });

  it('lets a note count in one project alone, and takes back a rule that the host still offers', async () => {
    const entry = (seq: number, words: string, note: string, undo?: BotLogEntry['undo']): BotLogEntry => ({ seq, botId: 'bot-1', at: NOW, kind: 'NOTE', words, note, runId: 'turn', ...(undo ? { undo } : {}) });
    const log = [entry(3, 'Interface work goes to Opus', 'From now on in every project', { kind: 'RULE', id: 'r1', before: [] }), entry(2, 'Tests go to Codex', 'From now on in every project'), entry(1, 'No exclamation marks', 'Remembered for every project', { kind: 'NOTE', id: 'n1' })];
    const talks = { 'talk-1': { runs: [run('turn', 1, { finalMessage: 'Understood.' })], chatMessages: [wrote('m1', 'turn', 'never again', 1)] } };
    const ops = { listBotNotes: async () => [{ id: 'n1', scope: 'PERSON', text: 'No exclamation marks' }] as never, saveBotNote: vi.fn(async () => ({ has: [], gets: [] })), undoBotChange: vi.fn(async () => undefined) };
    renderChats({ bots: [makeBotReading({})], chats, talks, log }, { taskId: 'talk-1' }, ops);
    fireEvent.click(await screen.findByRole('button', { name: 'Only storefront' }));
    await waitFor(() => expect(ops.saveBotNote).toHaveBeenCalledWith({ id: 'n1', scope: 'PROJECT', repositoryId: 'repository-1', text: 'No exclamation marks' }));
    fireEvent.click(within(screen.getByText(/Interface work goes to Opus/u).parentElement!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(ops.undoBotChange).toHaveBeenCalledWith({ seq: 3 }));
    expect(chat().queryByText(/Tests go to Codex/u)).toBeNull();
  });

  it('lists what it did in a turn that said nothing', async () => {
    const talks = { 'talk-1': {
      // The agent of the last one could not start, so its message is gone.
      runs: [run('first', 1, { finalMessage: 'Started.', endedAt: '2026-07-19T12:01:30.000Z' }), run('woken', 2, { endedAt: '2026-07-19T12:03:00.000Z' }), run('lost', 3, { status: 'FAILED', endedAt: '2026-07-19T12:03:10.000Z' })],
      chatMessages: [wrote('m1', 'first', 'begin', 1), wrote('m2', 'woken', 'Notice', 2, { wake: { notices: [], taskIds: [] } })]
    } };
    const decided: BotLogEntry = { seq: 1, botId: 'bot-1', at: '2026-07-19T12:02:30.000Z', kind: 'DECIDED', words: 'Free from 25 Euro on', or: ['Free from 40 Euro on'], runId: 'woken' };
    const { update } = renderChats({ bots: [makeBotReading({})], chats, talks, log: [decided] }, { taskId: 'talk-1' });
    expect(within(await screen.findByRole('list', { name: 'What you can still change' })).getByText('Free from 25 Euro on')).toBeTruthy();
    // A changed decision is a message of the person, and the others can be changed as before.
    const other: BotLogEntry = { ...decided, seq: 2, words: 'Dates in UTC', or: ['Local time'], changed: { to: 'Local time', at: '2026-07-19T12:04:00.000Z' } };
    await update({ log: [other, decided], talks: { 'talk-1': {
      runs: [...talks['talk-1'].runs, run('changed', 4, { finalMessage: 'Done.', endedAt: '2026-07-19T12:04:30.000Z' })],
      chatMessages: [...talks['talk-1'].chatMessages, wrote('m3', 'changed', 'Local time instead of “Dates in UTC”.', 3)]
    } } });
    expect(await screen.findByText('Done.')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'What you can still change' })).getAllByRole('button')).toHaveLength(1);
  });

  it('says what it remembered or forgot, and takes it back where it still stands so', async () => {
    const note = (id: string, words: string, runId: string, kind: 'NOTE' | 'FORGOTTEN'): BotLogEntry => ({ seq: Number(id.slice(1)), botId: 'bot-1', at: NOW, kind: 'NOTE', words, note: kind === 'NOTE' ? 'Remembered for every project' : 'Forgotten', undo: { kind, id }, runId });
    const log = [note('n3', 'Dates in UTC', 'turn', 'NOTE'), note('n2', 'Tabs, no spaces', 'turn', 'FORGOTTEN'), note('n1', 'No exclamation marks', 'turn', 'NOTE')];
    const talks = { 'talk-1': { runs: [run('turn', 1, { finalMessage: 'Understood.' })], chatMessages: [wrote('m1', 'turn', 'never again', 1)] } };
    // The note about dates was changed in Memory since.
    let stands = ['n1'];
    const ops = {
      listBotNotes: async () => stands.map((id) => ({ id })) as never,
      forgetBotNote: vi.fn(async ({ id }: { id: string }) => { stands = stands.filter((one) => one !== id); return { has: [], gets: [] }; }),
      restoreBotNote: vi.fn(async ({ id }: { id: string }) => { stands = [...stands, id]; })
    };
    renderChats({ bots: [makeBotReading({})], chats, talks, log }, { taskId: 'talk-1' }, ops);
    const made = await screen.findByText(/^Remembered for every project: No exclamation marks\./u);
    const gone = screen.getByText(/^Forgotten: Tabs, no spaces\./u);
    expect(chat().queryByText(/Dates in UTC/u)).toBeNull();
    fireEvent.click(within(made.parentElement!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(chat().queryByText(/No exclamation marks/u)).toBeNull());
    fireEvent.click(within(gone.parentElement!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(chat().queryByText(/Tabs, no spaces/u)).toBeNull());
    expect([ops.forgetBotNote.mock.calls, ops.restoreBotNote.mock.calls]).toEqual([[[{ id: 'n1' }]], [[{ id: 'n2' }]]]);
  });

  it('keeps the words of old turns whose steps are gone, with what the person had written', async () => {
    const talks = { 'talk-1': { runs: [], chatMessages: [wrote('m1', 'gone', 'how far is it?', 1)] } };
    renderChats({ bots: [makeBotReading({ page: { refs } })], chats, talks, said: [{ id: 'gone', botId: 'bot-1', afterOrder: 1, at: NOW, text: '[[task:t4]] is done.', runId: 'gone', line: 'Read Export orders' }] }, { taskId: 'talk-1' });
    expect(await screen.findByText('how far is it?')).toBeTruthy();
    expect(chat().getByText('Read Export orders')).toBeTruthy();
    expect(chat().getByRole('button', { name: 'Export orders' })).toBeTruthy();
  });

  it('reads the words before the newest ones as the reader comes to the top, each once', async () => {
    const old = (order: number) => ({ id: `said-${order}`, botId: 'bot-1', afterOrder: order, at: `2026-07-19T12:0${order}:00.000Z`, text: `Part ${order} is done.` });
    const listBotSaid = vi.fn(async ({ before }: { before?: number }) => (before === undefined ? [old(5), old(6)] : before === 5 ? [old(3), old(4), old(5)] : []));
    renderChats({ bots: [makeBotReading()], chats, talks: { 'talk-1': { runs: [], chatMessages: [wrote('m9', 'gone', 'hello', 9)] } } }, { taskId: 'talk-1' }, { listBotSaid });
    await waitFor(() => expect(chat().getAllByText(/is done/u).map((said) => said.textContent)).toEqual([3, 4, 5, 6].map((order) => `Part ${order} is done.`)));
    expect(listBotSaid).toHaveBeenLastCalledWith({ botId: 'bot-1', before: 5 });
  });
});

describe('what a bot asks', () => {
  const asks = makeBotReading({ work: { needs: [makeWorkRow('range', 'Date range', { stage: 'ASKS', running: undefined, asks: question.words })], now: [row] }, presence: 'asks', page: { questions: [question] } });

  it('is answered with one press: the card goes at once, and the caret is in the field', async () => {
    let taken: () => void = () => undefined;
    const answerBotQuestion = vi.fn(() => new Promise<void>((resolve) => { taken = resolve; }));
    const { update } = renderChats({ bots: [asks], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    const card = await screen.findByRole('region', { name: question.words });
    // It took no focus by itself, and says what waits for it.
    expect(card.contains(document.activeElement)).toBe(false);
    expect(within(card).getByText('Only Date range is waiting on this.')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'As negative amounts' }));
    expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'question-1', index: 0 });
    await waitFor(() => expect(screen.queryByRole('region', { name: question.words })).toBeNull());
    expect(document.activeElement).toBe(field());
    // Until the app did it, its row does not ask any more.
    expect(screen.getByRole('button', { name: /^Date range\. Answered/u })).toBeTruthy();
    await update({ bots: [makeBotReading({ work: { now: [row] } })] });
    await act(async () => taken());
    expect(screen.queryByRole('region', { name: question.words })).toBeNull();
  });

  // A long answer in a button is cut or breaks, and a hand on the keys goes to none of them.
  it('gives long answers a row and a key each, the bot’s own first', async () => {
    const answerBotQuestion = vi.fn(async () => undefined);
    const long = { ...question, answers: ['Leave them out of the export for good', 'Show them as negative amounts', 'Make a second file'], proposal: 1 };
    renderChats({ bots: [makeBotReading({ page: { questions: [long] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    const answers = within(await screen.findByRole('list', { name: 'Answers' })).getAllByRole('button').map((row) => row.textContent);
    expect(answers).toEqual(['Show them as negative amountsCtrl+1', 'Leave them out of the export for goodCtrl+2', 'Make a second fileCtrl+3']);
    fireEvent.keyDown(document.body, { key: '2', ctrlKey: true });
    await waitFor(() => expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'question-1', index: 0 }));
  });

  it('opens the sign-in of the agent that a task waits for, and stays until that agent is back', async () => {
    const answerBotQuestion = vi.fn(async () => undefined);
    const out: BotQuestion = { ...question, words: 'Grok is signed out', answers: ['Give it to Opus', 'Sign in'], then: [{ do: 'GIVE', use: { agent: 'claude-agent-acp' }, handover: 'Go on.' }, { do: 'SIGN_IN', agent: 'grok-acp' }] };
    const { connects } = renderChats({ bots: [makeBotReading({ page: { questions: [out] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(connects).toHaveBeenCalledWith('grok-acp');
    expect(answerBotQuestion).not.toHaveBeenCalled();
    expect(screen.getByText('Grok is signed out')).toBeTruthy();
  });

  it('shows on the same card how the browser of Designs downloads, and lets the person stop it', async () => {
    const browser: BotQuestion = { ...question, id: 'browser-1', taskId: undefined, waits: [], kind: 'BROWSER', words: 'Download the browser?', lines: 'I need it to look at pages. It has 212 MB.', answers: ['Not now', 'Download'], proposal: undefined };
    const read = (more: Partial<BotQuestion> = {}) => makeBotReading({ presence: 'asks', page: { questions: [{ ...browser, ...more }] } });
    const downloads = { 'design-browser': { bytes: 212_000_000, diskBytes: 629_000_000, percent: undefined as number | undefined } };
    const [answerBotQuestion, cancelProgramDownload] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
    const { update, host } = renderChats({ bots: [read()], chats }, { taskId: 'talk-1' }, { answerBotQuestion, cancelProgramDownload, listProgramDownloads: async () => structuredClone(downloads) });
    const card = await screen.findByRole('region', { name: browser.words });
    expect(within(card).getByText(browser.lines!)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Ask me later' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'browser-1', index: 1 }));
    downloads['design-browser'].percent = 43;
    await update({ bots: [read({ answer: { index: 1, at: NOW } })] });
    await act(async () => host.emit({ type: 'download.updated', scope: { kind: 'APP' }, payload: { id: 'design-browser' }, at: NOW }));
    const under = await screen.findByRole('region', { name: 'Downloading the browser, 43%' });
    expect(within(under).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('43');
    fireEvent.click(within(under).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(cancelProgramDownload).toHaveBeenCalledWith({ id: 'design-browser' }));
  });

  const previewAsks = (preview: NonNullable<NonNullable<BotQuestion['about']>['preview']>, more: Partial<BotQuestion> = {}): BotQuestion => ({
    ...question, id: 'preview-1', taskId: undefined, waits: [], proposal: undefined, kind: 'PREVIEW', words: 'Start the storefront preview?', answers: ['Not now', 'Always start it', 'Start'], about: { preview }, ...more
  });

  it('shows all that a preview runs before the yes to its start, and there alone', async () => {
    const answerBotQuestion = vi.fn(async () => ({}));
    const preview = { repositoryId: 'repository-1', step: 'START' as const, of: { kind: 'PROJECT' as const, id: 'repository-1' }, key: 'k', runs: [{ name: 'install', words: 'npm ci', code: true as const, facts: ['at every start'] }, { name: 'web', words: 'npm run dev', code: true as const, facts: [] }] };
    const { update } = renderChats({ bots: [makeBotReading({ presence: 'asks', page: { questions: [previewAsks(preview)] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    const card = await screen.findByRole('region', { name: 'Start the storefront preview?' });
    for (const words of ['npm ci', 'npm run dev']) expect(within(card).getByText(words)).toBeTruthy();
    expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Not now', 'Always start it', expect.stringMatching(/^Start/u)]);
    fireEvent.click(within(card).getByRole('button', { name: 'Always start it' }));
    await waitFor(() => expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'preview-1', index: 1 }));
    await waitFor(() => expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Start' }).disabled).toBe(false));
    fireEvent.click(within(card).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'preview-1', index: 2 }));
    // It stays while the preview starts, and says why that came to nothing.
    await update({ bots: [makeBotReading({ page: { questions: [previewAsks(preview, { answer: { index: 1, at: NOW } })] } })] });
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeTruthy();
    await update({ bots: [makeBotReading({ page: { questions: [previewAsks({ ...preview, failed: 'The preview did not start.' })] } })] });
    expect(await screen.findByText('The preview did not start.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('leads to the preview of the task in which an agent drafts one, and is gone from the chat then', async () => {
    const setUp = previewAsks({ repositoryId: 'repository-1', step: 'SET_UP' }, { words: 'Set up a preview for storefront?', answers: ['Not now', 'Set up preview'] });
    const { onOpenTask, update } = renderChats({ bots: [makeBotReading({ presence: 'asks', page: { questions: [setUp] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion: async () => ({ opens: 'task-9' }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Set up preview' }));
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('task-9', 'preview'));
    await update({ bots: [makeBotReading({ page: { questions: [{ ...setUp, answer: { index: 1, at: NOW } }] } })] });
    await waitFor(() => expect(screen.queryByRole('region', { name: setUp.words })).toBeNull());
  });

  it('comes back with the reason where the answer was not taken', async () => {
    renderChats({ bots: [asks], chats }, { taskId: 'talk-1' }, { answerBotQuestion: async () => { throw new Error('offline'); } });
    fireEvent.click(await screen.findByRole('button', { name: 'Leave them out' }));
    expect(await screen.findByRole('region', { name: question.words })).toBeTruthy();
  });

  it('says in a line of its own how many come after it, also where a right is asked for', async () => {
    const permission = { id: 'permission-1', botId: 'bot-1', acts: [], repositoryIds: ['repository-1'], askedAt: NOW, state: 'ASKED' as const };
    const { update } = renderChats({ bots: [makeBotReading({ presence: 'asks', page: { questions: [question, { ...question, id: 'question-2' }] } })], chats }, { taskId: 'talk-1' });
    expect(await screen.findByText('1 more question after this.')).toBeTruthy();
    await update({ bots: [makeBotReading({ presence: 'asks', page: { questions: [question, { ...question, id: 'question-2' }], asks: permission } })] });
    expect(await screen.findByText('2 more questions after this.')).toBeTruthy();
  });

  it('keeps a goal with the yes that leads, and offers no second way to wait', async () => {
    const answerBotQuestion = vi.fn(async () => undefined);
    const { taskId: _task, proposal: _proposal, ...asked } = question;
    const goal: BotQuestion = { ...asked, kind: 'GOAL', words: 'Keep “Fast receipt” as a goal?', answers: ['Not now', 'Start'], about: { goalId: 'goal-1' }, waits: [] };
    renderChats({ bots: [makeBotReading({ presence: 'asks', page: { questions: [goal] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    const card = within(await screen.findByRole('region', { name: goal.words }));
    expect(card.getAllByRole('button').map((button) => button.textContent)).toEqual(['Not now', 'Start']);
    fireEvent.click(card.getByRole('button', { name: 'Start' }));
    expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'question-1', index: 1 });
  });

  it('offers one way to wait where an agent is at its limit, and a later time where its sign-in is missing', async () => {
    const give = { do: 'GIVE' as const, use: { agent: 'claude-agent-acp' }, handover: 'Go on.' };
    const limit: BotQuestion = { ...question, words: 'Grok is at its limit until 9:00 AM', answers: ['Give it to Opus', 'Wait'], then: [give, { do: 'WAIT' }] };
    const out: BotQuestion = { ...question, id: 'question-2', words: 'Grok is signed out', answers: ['Give it to Opus', 'Sign in'], then: [give, { do: 'SIGN_IN', agent: 'grok-acp' }] };
    const { update } = renderChats({ bots: [makeBotReading({ page: { questions: [limit] } })], chats }, { taskId: 'talk-1' });
    const steps = async (title: string) => within(await screen.findByRole('region', { name: title })).getAllByRole('button').map((button) => button.textContent);
    expect(await steps(limit.words)).toEqual(['Wait', 'Give it to Opus']);
    await update({ bots: [makeBotReading({ page: { questions: [out] } })] });
    expect(await steps(out.words)).toEqual(['Later', 'Sign in', 'Give it to Opus']);
  });

  it('gives a right only with a press, for exactly what the card shows', async () => {
    const giveBotPermission = vi.fn(async () => undefined);
    const permission = { id: 'permission-1', botId: 'bot-1', acts: ['PUSH', 'MERGE'] as const, repositoryIds: ['repository-1'], askedAt: NOW, endsAt: '2099-01-01T09:00:00.000Z', state: 'ASKED' as const };
    renderChats({ bots: [makeBotReading({ page: { questions: [question], asks: { ...permission, acts: [...permission.acts] } } })], chats }, { taskId: 'talk-1' }, { giveBotPermission });
    const card = within(await screen.findByRole('region', { name: 'What can I do while you’re away?' }));
    // One card at a time, and a right comes first.
    expect(screen.queryByRole('region', { name: question.words })).toBeNull();
    fireEvent.click(card.getByRole('checkbox', { name: /^Merge/u }));
    fireEvent.click(card.getByRole('button', { name: /^Allow until/u }));
    expect(giveBotPermission).toHaveBeenCalledWith({ id: 'permission-1', acts: ['PUSH'], repositoryIds: ['repository-1'], endsAt: permission.endsAt });
  });

  it('shows of the rights only those that change something here, and what each cannot do', async () => {
    const permission = { id: 'permission-1', botId: 'bot-1', acts: ['MERGE' as const], repositoryIds: ['repository-1'], askedAt: NOW, endsAt: '2099-01-01T09:00:00.000Z', state: 'ASKED' as const };
    const away = { acts: ['APPROVE', 'PUSH', 'MERGE'] as BotAct[], onlyKnown: ['grok-acp'], fullAccess: 1, withoutChecks: ['repository-1'] };
    renderChats({ bots: [makeBotReading({ page: { asks: permission, away } })], chats }, { taskId: 'talk-1' });
    const card = within(await screen.findByRole('region', { name: 'What can I do while you’re away?' }));
    expect(card.getAllByRole('checkbox').map((box) => [(box as HTMLInputElement).checked, (box as HTMLInputElement).disabled])).toEqual([[false, false], [true, true], [true, false]]);
    expect(card.getByText('Grok and work not from your words alone only get commands you’ve approved before.')).toBeTruthy();
    expect(card.getByText('storefront has no checks, so merges there wait for you.')).toBeTruthy();
    expect(card.getByText(/1 task has full access and asks nobody\.$/u)).toBeTruthy();
  });

  it('shows the whole command that a press lets an agent run', async () => {
    const command = `curl -O https://example.test/${'a'.repeat(300)}`;
    const step = { ...question, kind: 'STEP' as const, words: 'Let Codex run this in “Date range”?', ...stepAnswers('APPROVE'), about: { step: { taskId: 'range', act: 'APPROVE' as const, request: { id: 'request-1', command } } } };
    const answerBotQuestion = vi.fn(async () => undefined);
    renderChats({ bots: [makeBotReading({ page: { questions: [step] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
    const card = within(await screen.findByRole('region', { name: step.words }));
    expect(card.getByText(command)).toBeTruthy();
    expect(card.getByText(/^Always approve covers what you’ve approved before and what a second agent lets through\./u)).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Always approve' }));
    expect(answerBotQuestion).toHaveBeenCalledWith({ id: question.id, index: 1 });
  });
});

describe('the card of a finished task', () => {
  const [task, seen] = [{ stage: 'CAN_MERGE' as const, running: undefined }, [{ path: '/start', pictures: ['w', 'wd', 'p', 'pd', 'b'] }]];
  const talks = { 'talk-1': { runs: [run('turn', 1, { finalMessage: 'It is ready.' })], chatMessages: [wrote('m1', 'turn', 'faster, please', 1)] } };
  const card = (more: object, preview: boolean, ops: object = {}, page: object = {}) => {
    renderChats({ bots: [makeBotReading({ work: { needs: [makeWorkRow('csv', 'Faster landing page', { ...task, ...more })] }, page })], chats, talks }, { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: preview }), ...ops });
    return screen.findByRole('region', { name: 'Faster landing page' }).then((region) => within(region));
  };

  it('shows the page after the change first, the one from before one press away, and only what the bot saw', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:picture'), revokeObjectURL: vi.fn() }));
    const readBotLook = vi.fn(async () => ({ bytes: new ArrayBuffer(1) }));
    const shown = await card({ seen }, true, { readBotLook });
    expect(shown.getAllByRole('tab').map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([['After', 'true'], ['Before', 'false'], ['Phone', 'false'], ['Dark', 'false']]);
    // The first view is read first.
    await waitFor(() => expect(readBotLook.mock.calls).toEqual(['w', 'b', 'p', 'pd', 'wd'].map((picture) => [{ taskId: 'csv', picture }])));
    fireEvent.click(shown.getByRole('tab', { name: 'Before' }));
    expect(await shown.findByRole('img', { name: '/start, Before' })).toBeTruthy();
    expect(shown.queryByRole('img', { name: '/start, After' })).toBeNull();
    expect(shown.queryByText(/not seen/iu)).toBeNull();
  });

  it('opens the page with Try it, and goes to the preview of the task where a step of the person is missing', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const tryTask = vi.fn(async (): Promise<object> => ({ url: 'http://127.0.0.1:41000/start', opened: false }));
    const startApplicationPreview = vi.fn(async () => undefined);
    const shown = await card({ seen }, true, { tryTask, startApplicationPreview, readBotLook: async () => { throw new Error('gone'); } });
    // Pictures that are gone take no step away.
    expect((await shown.findAllByText('This picture could not be read')).length).toBeGreaterThan(0);
    fireEvent.click(shown.getByRole('button', { name: 'Try it' }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith('http://127.0.0.1:41000/start', '_blank', 'noopener,noreferrer'));
    expect(tryTask).toHaveBeenCalledWith({ taskId: 'csv', path: '/start' });
    expect(startApplicationPreview).not.toHaveBeenCalled();
    // Where only the yes is missing, its card comes in this chat, and nobody is led away.
    tryTask.mockResolvedValueOnce({ asks: true });
    fireEvent.click(shown.getByRole('button', { name: 'Try it' }));
    await waitFor(() => expect(tryTask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(shown.getByRole<HTMLButtonElement>('button', { name: 'Try it' }).getAttribute('aria-busy')).not.toBe('true'));
    expect([startApplicationPreview.mock.calls, opened.mock.calls.length]).toEqual([[], 1]);
    tryTask.mockResolvedValueOnce({ waits: true });
    fireEvent.click(shown.getByRole('button', { name: 'Try it' }));
    await waitFor(() => expect(startApplicationPreview).toHaveBeenCalledWith({ taskId: 'csv' }));
  });

  it('counts no review that ended without a verdict', async () => {
    const csv = { runs: [run('review', 1, { taskId: 'csv', mode: 'REVIEW', finalMessage: 'I stopped here.' })], chatMessages: [] };
    renderChats({ bots: [makeBotReading({ work: { needs: [makeWorkRow('csv', 'Faster landing page', task)] } })], chats, talks: { ...talks, csv } }, { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: true }) });
    expect(within(await screen.findByRole('region', { name: 'Faster landing page' })).getByText(/nobody reviewed it\.$/u)).toBeTruthy();
  });

  it('says that the bot did not see the page, and offers to set up the preview only for a change of the interface', async () => {
    const shown = await card({ unseen: true }, false);
    // The step stands beside the words that ask for it.
    expect(shown.getByText('Monki did not see the page yet.')).toBeTruthy();
    expect(shown.getAllByRole('button').map((button) => button.textContent)).toEqual(['Set up preview', 'Open task']);
  });

  it('leaves the set-up to the card at the field while that one offers it', async () => {
    const asks: BotQuestion = { ...question, id: 'preview-1', taskId: undefined, waits: [], proposal: undefined, kind: 'PREVIEW', words: 'Set up a preview for storefront?', answers: ['Not now', 'Set up preview'], about: { preview: { step: 'SET_UP', repositoryId: 'repository-1' } } };
    const shown = await card({ unseen: true, repositoryId: 'repository-1' }, false, {}, { questions: [asks] });
    expect(shown.getAllByRole('button').map((button) => button.textContent)).toEqual(['Open task']);
    expect(screen.getAllByRole('button', { name: 'Set up preview' })).toHaveLength(1);
  });

  it('says where the app has no browser for the system, and leads with the look of the person', async () => {
    const shown = await card({ unseen: true }, true, {}, { noBrowser: true });
    expect(shown.getByText('Monki cannot open pages on this system.')).toBeTruthy();
    expect(shown.getAllByRole('button').map((button) => button.textContent)).toEqual([expect.stringMatching(/^Look at it/u), 'Open task']);
  });

  it('names the part of the interface that the bot could not see', async () => {
    expect((await card({ seen, unseen: 'the menu' }, true, { readBotLook: () => new Promise(() => undefined) })).getByText('Monki did not see the menu yet.')).toBeTruthy();
  });

  it('stands once: under the words of the last turn that showed it, with a claim as a claim, and at the end only where no turn did', async () => {
    const shows = [{ taskId: 'csv', claims: [{ from: 'codex', words: 'The page opens in half the time.' }] }];
    const work = { needs: [makeWorkRow('csv', 'Faster landing page', task), makeWorkRow('dark', 'Dark receipt', { ...task, repositoryId: 'repository-2' })] };
    const both = { 'talk-1': {
      runs: [run('first', 1, { finalMessage: 'It is ready.' }), run('woken', 2, { finalMessage: 'Nobody reads this.' }), run('last', 3, { finalMessage: 'Anything else?' })],
      chatMessages: [wrote('m1', 'first', 'faster, please', 1), wrote('m2', 'woken', 'Notice', 2, { wake: { notices: [], taskIds: [] } }), wrote('m3', 'last', 'thanks', 3)]
    } };
    renderChats({ bots: [makeBotReading({ work })], chats, talks: both, log: [{ ...line('woken', []), seq: 2, shows }, { ...line('first', []), shows: [{ taskId: 'csv' }] }] }, { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: false }) });
    const card = await screen.findByRole('region', { name: 'Faster landing page' });
    await screen.findByRole('region', { name: 'Dark receipt' });
    expect(screen.getAllByRole('region', { name: 'Faster landing page' })).toHaveLength(1);
    // The turn that the app opened said nothing, and shows because of its card.
    expect(card.closest('article')!.textContent).not.toMatch(/Notice|Nobody reads|kept/u);
    expect(within(card).getByRole('figure').textContent).toBe('Codex says, not verifiedThe page opens in half the time.');
    expect(screen.getByRole('region', { name: 'Dark receipt' }).closest('article')).toBeNull();
  });

  it('holds the lines that do the work, and drops them once the change is another one', async () => {
    const lines = { path: 'src/csv.ts', change: 'c1', text: 'export function cell(value) {\n  return quoted(value);\n}' };
    const bots = (change: string) => [makeBotReading({ work: { needs: [makeWorkRow('csv', 'Faster landing page', { ...task, change })] } })];
    const { update } = renderChats({ bots: bots('c1'), chats, talks, log: [{ ...line('turn', []), shows: [{ taskId: 'csv', lines }] }] }, { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: false }) });
    const card = within(await screen.findByRole('region', { name: 'Faster landing page' }));
    expect(card.getByRole('group', { name: 'Lines of src/csv.ts' }).textContent).toBe(lines.text);
    expect(card.getByText('src/csv.ts')).toBeTruthy();
    await update({ bots: bots('c2') });
    await waitFor(() => expect(card.queryByRole('group')).toBeNull());
    expect(card.getByRole('button', { name: 'Open task' })).toBeTruthy();
  });

  it('that a turn showed says where the task went since, and keeps only the steps that are left', async () => {
    const bots = (list: 'now' | 'today', more: object) => [makeBotReading({ work: { [list]: [makeWorkRow('csv', 'Faster landing page', { running: undefined, seen, ...more })] } })];
    const { update } = renderChats({ bots: bots('now', { stage: 'WORKS', running: true, step: 'Editing files' }), chats, talks, log: [{ ...line('turn', []), shows: [{ taskId: 'csv' }] }] },
      { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: true }), readBotLook: () => new Promise(() => undefined) });
    const card = within(await screen.findByRole('region', { name: 'Faster landing page' }));
    expect(card.getByText(/editing files\.$/u).textContent).not.toContain('nothing is open');
    await update({ bots: bots('today', { stage: 'MERGED' }) });
    expect(await card.findByText(/^Merged\. .*wrote it/u)).toBeTruthy();
    expect(card.getByRole('button', { name: 'Open task' })).toBeTruthy();
    expect(card.queryByRole('button', { name: /Merge|Try it|preview/u })).toBeNull();
  });

  it('has no step for a page where the change has none', async () => {
    const shown = await card({}, false);
    expect(shown.queryByRole('button', { name: /preview|Try it/u })).toBeNull();
    expect(shown.queryByRole('tab')).toBeNull();
  });
});

it('says until when it takes a break, goes on with one press, and says nothing of it while it works', async () => {
  const goOnNow = vi.fn(async () => undefined);
  const reading = (breakUntil?: string, presence: 'here' | 'thinking' = 'here') => makeBotReading({ presence, page: { bot: makeBot(breakUntil ? { breakUntil } : {}) } });
  const breakUntil = new Date(Date.now() + 3 * 3_600_000).toISOString();
  const { update } = renderChats({ bots: [reading(breakUntil)], chats }, { taskId: 'talk-1' }, { goOnNow });
  expect(await screen.findByText(`Taking a break until ${comingTime(breakUntil)}`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Continue now' }));
  expect(goOnNow).toHaveBeenCalledWith({ botId: 'bot-1' });
  await update({ bots: [reading()] });
  await waitFor(() => expect(screen.queryByText(/Taking a break/u)).toBeNull());
  await update({ bots: [reading(breakUntil, 'thinking')], talks: { 'talk-1': { runs: [run('turn', 1, { status: 'RUNNING' })], chatMessages: [wrote('m1', 'turn', 'and?', 1)] } } });
  expect(await screen.findByText('Thinking')).toBeTruthy();
  expect(screen.queryByText(/Taking a break/u)).toBeNull();
});

it('stands at the field of a task it leads from the first frame, before the task is read', async () => {
  renderChats({ bots: [makeBotReading({ work: { now: [row] } })], chats }, { taskId: 'csv' }, { getTaskDetail: () => new Promise(() => undefined), getBotLead: () => new Promise(() => undefined) });
  expect(await screen.findByText('Monki is on this task, and waits while you write.')).toBeTruthy();
});

it('shows what the person sends before the host has it, and brings it to the host once', async () => {
  let stored: () => void = () => undefined;
  const sendChatMessage = vi.fn((_input: object) => new Promise<void>((resolve) => { stored = resolve; }));
  renderChats({ bots: [makeBotReading()], chats }, { taskId: 'talk-1' }, { sendChatMessage });
  fireEvent.change(await waitFor(field), { target: { value: 'make the header smaller' } });
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(await screen.findByText('make the header smaller', { selector: ':not(textarea)' })).toBeTruthy();
  expect(screen.getByText('Thinking')).toBeTruthy();
  expect(field().value).toBe('');
  await act(async () => stored());
  expect(sendChatMessage).toHaveBeenCalledOnce();
});

describe('the first page of a bot', () => {
  const fresh = makeBotReading({ state: 'NEW', page: { bot: makeBot({ state: 'NEW' }) } });

  it('starts with one press for all projects and the chosen notes, and goes over into the chat', async () => {
    const beginBot = vi.fn(async () => undefined);
    const note = (id: string, chosen: boolean) => ({ id, from: 'Claude' as const, text: id, scope: 'PERSON' as const, at: NOW, chosen });
    const { update } = renderChats({ bots: [fresh], chats }, { taskId: 'talk-1' }, { beginBot, readBotImport: async () => ({ notes: [note('short answers', true), note('old', false)], skipped: 0 }) });
    expect(await screen.findByRole('button', { name: '1 note from Claude' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get started' }));
    await waitFor(() => expect(beginBot).toHaveBeenCalledWith({ botId: 'bot-1', noteIds: ['short answers'] }));
    await update({ bots: [makeBotReading()] });
    expect(await screen.findByText('Thinking')).toBeTruthy();
    expect(field()).toBeTruthy();
  });

  it('stays until the chat is read, so the character goes from the card to the field and nothing stands there without it', async () => {
    let answer: (page: unknown) => void = () => undefined;
    const getTaskDetail = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { update } = renderChats({ bots: [fresh], chats }, { taskId: 'talk-1' }, { beginBot: async () => undefined, getTaskDetail });
    fireEvent.click(await screen.findByRole('button', { name: 'Get started' }));
    await update({ bots: [makeBotReading()] });
    expect(screen.getByRole('button', { name: 'Get started' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(async () => answer(detailPage({ task: makeTaskRecord({ id: 'talk-1', kind: 'TALK' }), runs: [], chatMessages: [] })));
    expect(field()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Get started' })).toBeNull();
  });

  it('goes away with Not now, and leaves the person\'s own chats as they were', async () => {
    const updateBot = vi.fn(async () => undefined);
    const { update, place } = renderChats({ bots: [fresh], chats: [chatEntry('own', 'Pricing page wording')] }, { main: true }, { updateBot });
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(updateBot).toHaveBeenCalledWith({ botId: 'bot-1', state: 'OFF' }));
    await update({ bots: [makeBotReading({ state: 'OFF', page: { bot: makeBot({ state: 'OFF' }) } })] });
    await waitFor(() => expect(place()).toEqual({}));
    expect(screen.queryByRole('region', { name: 'Monki' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Pricing page wording/u })).toBeTruthy();
  });
});

describe('a pull request that conflicts with its base', () => {
  it.each([
    ['offers no way to bring both sides together in a branch that is not the app\'s own', true, 'Squash and merge'],
    ['offers it in the app\'s own branch', undefined, 'Bring together']
  ] as const)('%s', async (_name, alone, step) => {
    const headSha = 'a'.repeat(40);
    const row = makeWorkRow('one', 'Export orders', { stage: 'CAN_MERGE', running: undefined, collides: 'main', ...(alone ? { alone } : {}) });
    renderChats({ bots: [makeBotReading({ work: { needs: [row] } })], chats: [...chats, chatEntry('one', 'Export orders')] }, { taskId: 'talk-1' }, {
      getApplicationPreview: async () => ({ hasConfigurationFile: false }),
      readPullRequestMergeOptions: async () => ({
        methods: ['SQUASH'], defaultMethod: 'SQUASH', deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task/one', base: 'main',
        gate: { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING', role: 'write', headSha }
      }),
      getTaskDetail: async ({ taskId }: { taskId: string }) => {
        const task = makeTaskRecord({ id: taskId, kind: taskId === 'talk-1' ? 'TALK' : 'NORMAL', title: taskId });
        const page = detailPage({ task, runs: [run('turn', 1, { taskId, chatId: taskId })], chatMessages: [wrote('m1', 'turn', 'can it go in?', 1, { taskId, chatId: taskId })] });
        if (page.kind === 'FULL' && taskId === 'one') page.detail.pullRequests = [{ id: 'pull-one', taskId, iterationId: task.currentIterationId!, worktreeId: 'worktree', number: 41, url: 'https://github.com/example/shop/pull/41', status: 'OPEN_READY', headRefOid: headSha, observedAt: NOW }];
        return page;
      }
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Merge…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(/^Conflicts with main/u)).toBeTruthy();
    const button = dialog.getByRole<HTMLButtonElement>('button', { name: step });
    // Only the Git host helps there.
    expect([button.disabled || button.getAttribute('aria-disabled') === 'true', Boolean(dialog.queryByRole('link', { name: 'Open on GitHub' }))]).toEqual([Boolean(alone), Boolean(alone)]);
  });
});

describe('several pull requests that are ready', () => {
  const ready = ['one', 'two', 'three', 'own'].map((id) => makeWorkRow(id, `Task ${id}`, { stage: 'CAN_MERGE', running: undefined, ...(id === 'two' ? { held: 'Can change how the checks run' } : {}), ...(id === 'own' ? { held: 'Its branch is not the app’s own', alone: true } : {}) }));
  const open = () => {
    const mergeReady = vi.fn(async () => undefined);
    renderChats({ bots: [makeBotReading({ work: { needs: ready } })], chats: [...chats, ...ready.map(({ taskId, title }) => chatEntry(taskId, title))] }, { taskId: 'talk-1' }, {
      mergeReady, getApplicationPreview: async () => ({ hasConfigurationFile: false }), readPullRequestMergeOptions: async () => ({ methods: ['SQUASH', 'MERGE'], defaultMethod: 'SQUASH', deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task/one', base: 'main' }),
      getTaskDetail: async ({ taskId }: { taskId: string }) => {
        const task = makeTaskRecord({ id: taskId, kind: taskId === 'talk-1' ? 'TALK' : 'NORMAL', title: taskId });
        const page = detailPage({ task, runs: [run('turn', 1, { taskId, chatId: taskId })], chatMessages: [wrote('m1', 'turn', 'what can go in?', 1, { taskId, chatId: taskId })] });
        if (page.kind === 'FULL' && taskId === 'one') page.detail.pullRequests = [{ id: `pull-${taskId}`, taskId, iterationId: task.currentIterationId!, worktreeId: 'worktree', number: 41, url: 'https://github.com/example/shop/pull/41', status: 'OPEN_READY', headRefOid: 'a'.repeat(40), observedAt: NOW }];
        return page;
      }
    });
    return { mergeReady };
  };

  it('merge in their order with one press, after the dialog said what speaks against one of them, and without one in the person\'s own checkout', async () => {
    const { mergeReady } = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Merge all…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Merge 3 pull requests' }));
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Task one', 'Task twoCan change how the checks run', 'Task three']);
    // The branch of a task stays, and nothing offers another way here.
    expect(dialog.queryByRole('checkbox')).toBeNull();
    fireEvent.click(await dialog.findByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(mergeReady).toHaveBeenCalledWith({ taskIds: ['one', 'two', 'three'], method: 'SQUASH' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stand where the last of them became ready, and what is said after that stays the newest', async () => {
    const talks = { 'talk-1': { runs: [run('first', 1, { finalMessage: 'Both are done.' }), run('later', 5, { finalMessage: 'The shop has three pages.' })], chatMessages: [wrote('m1', 'first', 'are they done?', 1), wrote('m2', 'later', 'and the shop?', 5)] } };
    const at = (minute: number) => ready.slice(0, 2).map((row) => ({ ...row, readyAt: `2026-07-19T12:0${minute}:30.000Z` }));
    const shown = (needs: typeof ready) => ({ bots: [makeBotReading({ work: { needs } })] });
    const { update } = renderChats({ ...shown(at(2)), chats: [...chats, ...ready.map(({ taskId, title }) => chatEntry(taskId, title))], talks }, { taskId: 'talk-1' }, { getApplicationPreview: async () => ({ hasConfigurationFile: false }) });
    const follows = async (words: string) => (await screen.findByText('2 pull requests are ready')).compareDocumentPosition(await screen.findByText(words)) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect([Boolean(await follows('Both are done.')), Boolean(await follows('The shop has three pages.'))]).toEqual([false, true]);
    await update(shown(at(6)));
    await waitFor(async () => expect(Boolean(await follows('The shop has three pages.'))).toBe(false));
  });

  it('come one at a time where the person wants that', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'One by one' }));
    expect(await screen.findByRole('button', { name: 'Merge…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Merge all…' })).toBeNull();
  });
});
