import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotGoal, BotLogEntry, BotNote, BotQuestion, BotRule } from '../../../shared/bot';
import { BOT_TEMPLATES } from '../../../shared/botTemplates';
import type { Repository } from '../../../shared/contracts';
import { makeBot, makeBotReading, makeWorkRow, minutes, NOW } from '../../../testSupport/botRecords';
import { chatEntry, renderChats } from '../../../testSupport/chatsPageKit';
import { testHost } from '../../../testSupport/hostTestKit';
import { SetUpGitDialog } from '../local/SetUpGitDialog';
import { NewBot } from './NewBot';
import { BotSettings } from './BotSettings';

beforeEach(() => window.localStorage.clear());

const days = (count: number) => minutes(count * 24 * 60);
const chats = [chatEntry('hero', 'Smaller hero image'), chatEntry('csv', 'Export orders')];
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const goal = (id: string, title: string, more: Partial<BotGoal> = {}): BotGoal => ({
  id, botId: 'bot-1', title, good: `${title}.`, repositoryId: 'repository-1', looks: 'CHANGES', then: 'PROPOSE', ends: false, values: [], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', refused: 0, results: [],
  createdAt: days(-30), updatedAt: NOW, ...more
});
const note = (id: string, text: string, more: Partial<BotNote> = {}): BotNote => ({ id, scope: 'PERSON', text, source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', givenTo: 0, createdAt: NOW, updatedAt: NOW, ...more });

/** The chat of the bot with one of its views beside it. */
async function open(view: string, page: Parameters<typeof makeBotReading>[0], ops: Parameters<typeof renderChats>[2] = {}) {
  const shown = renderChats({ bots: [makeBotReading(page)], chats }, { taskId: 'talk-1' }, ops);
  // It stands open where the test before left it.
  const door = await screen.findByRole('button', { name: /^(?:Show Goals, Memory and Agents|Hide the panel)$/u });
  if (door.getAttribute('aria-label')?.startsWith('Show')) fireEvent.click(door);
  fireEvent.click(await screen.findByRole('tab', { name: view }));
  return shown;
}

// The person asks about a goal while they read it, so neither takes the place of the other.
it('opens what the bot holds beside its chat, and one key closes it and brings it back', async () => {
  renderChats({ bots: [makeBotReading({ page: { goals: [goal('fast', 'A faster start page')] } })], chats, said: [{ id: 'said', botId: 'bot-1', afterOrder: 0, at: NOW, text: 'Good morning.' }] }, { taskId: 'talk-1' });
  fireEvent.click(await screen.findByRole('button', { name: 'Goals' }));
  expect(within(screen.getByRole('tabpanel', { name: 'Goals' })).getByRole('heading', { name: 'A faster start page' })).toBeTruthy();
  expect(await screen.findByText('Good morning.')).toBeTruthy();
  // The words at the field led there, and the one sign at the end of the line leads back.
  expect(screen.queryByRole('button', { name: 'Goals' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Memory' }));
  const turn = () => fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true, shiftKey: true });
  turn();
  await waitFor(() => expect(screen.queryByRole('tabpanel')).toBeNull());
  expect(screen.getByRole('button', { name: 'Show Goals, Memory and Agents' })).toBeTruthy();
  turn();
  expect(await screen.findByRole('tabpanel', { name: 'Memory' })).toBeTruthy();
});

it('gives the bot only the open tasks that the person picks', async () => {
  const answerBotQuestion = vi.fn(async () => undefined);
  const question: BotQuestion = { id: 'open', botId: 'bot-1', waits: [], kind: 'QUESTION', words: 'Should I look after the two that are open?', answers: ['Yes, both', 'Leave them'], about: { openTaskIds: ['hero', 'csv'] }, state: 'OPEN', createdAt: NOW, updatedAt: NOW };
  renderChats({ bots: [makeBotReading({ page: { questions: [question] } })], chats }, { taskId: 'talk-1' }, { answerBotQuestion });
  fireEvent.click(await screen.findByRole('button', { name: 'Choose…' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Export orders' }));
  expect(answerBotQuestion).not.toHaveBeenCalled();
  press('Look after 1');
  await waitFor(() => expect(answerBotQuestion).toHaveBeenCalledWith({ id: 'open', index: 0, taskIds: ['hero'] }));
});

it('sends the person’s own way in place of what the bot decided', async () => {
  const changeBotDecision = vi.fn(async () => undefined);
  const entry: BotLogEntry = { seq: 7, botId: 'bot-1', at: minutes(1), kind: 'DECIDED', words: 'Dates stand in local time', or: ['Dates in UTC'], undo: { kind: 'DECISION', id: 'd' } };
  renderChats({ bots: [makeBotReading({ page: {} })], chats, log: [entry], said: [{ id: 'told', botId: 'bot-1', afterOrder: 1, at: NOW, text: 'The export is done.' }] }, { taskId: 'talk-1' }, { changeBotDecision });
  fireEvent.click(await screen.findByRole('button', { name: 'Change: Dates stand in local time' }));
  expect(screen.getByRole('button', { name: 'Dates in UTC' })).toBeTruthy();
  fireEvent.change(field('Something else'), { target: { value: 'Dates in the shop’s time' } });
  press('Use this');
  await waitFor(() => expect(changeBotDecision).toHaveBeenCalledWith({ seq: 7, to: 'Dates in the shop’s time' }));
});

describe('Goals', () => {
  const fast = goal('fast', 'Page opens in a second', {
    measure: { kind: 'PAGE', path: '/' }, target: { is: 'UNDER', value: 1 }, values: [{ at: days(-20), value: 2.6, tip: 'a' }, { at: days(-6), value: 1.9, tip: 'b', by: ['hero', 'gone'] }, { at: days(-1), value: 1.9, tip: 'c' }]
  });
  const guide = goal('guide', 'New people start in ten minutes', { proposal: { id: 'idea', title: 'Say how the database starts', brief: 'One command.', at: NOW } });

  it('lead from the point on the line to the task that moved the number, by its name alone', async () => {
    const { place } = await open('Goals', { page: { goals: [guide, fast] } });
    // The one with a number that moved stands large, whatever its place in the list.
    expect(await screen.findByRole('heading', { name: 'Page opens in a second' })).toBeTruthy();
    // The other task is gone, so nobody claims that there were two.
    fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Smaller hero image' }));
    expect(place()).toEqual({ taskId: 'hero' });
  });

  it('start an idea only by the person’s press, and say no to it in place', async () => {
    const answerBotProposal = vi.fn(async () => undefined);
    await open('Goals', { page: { goals: [fast, guide] } }, { answerBotProposal });
    fireEvent.click(await screen.findByRole('button', { name: 'See idea' }));
    expect(screen.getByText('One command.')).toBeTruthy();
    expect(answerBotProposal).not.toHaveBeenCalled();
    press('Not this one');
    expect(answerBotProposal).toHaveBeenCalledWith({ goalId: 'guide', proposalId: 'idea', start: false });
  });

  it('take the target from the sentence, and store a measure that code can take', async () => {
    const saveBotGoal = vi.fn(async () => fast);
    await open('Goals', { page: { goals: [] } }, { saveBotGoal });
    fireEvent.click(await screen.findByRole('button', { name: 'New goal' }));
    fireEvent.change(field('What should be true?'), { target: { value: 'The start page opens in under 1.5 seconds. It matters on phones.' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'How to tell' }));
    fireEvent.click(await screen.findByRole('option', { name: 'How fast a page opens' }));
    fireEvent.change(field('Page'), { target: { value: 'start' } });
    expect(field('At most, in seconds').value).toBe('1.5');
    press('Add goal');
    await waitFor(() => expect(saveBotGoal).toHaveBeenCalledWith(expect.objectContaining({
      title: 'The start page opens in under 1.5 seconds', measure: { kind: 'PAGE', path: '/start' }, target: { is: 'UNDER', value: 1.5 }, then: 'PROPOSE'
    })));
  });
});

describe('Memory', () => {
  const notes = [note('gray', 'No tiny gray text', { source: { kind: 'SAID', quote: 'i hate tiny gray text', messageId: 'm', taskId: 'talk-1', at: NOW } }), note('db', 'Tests need a database', { scope: 'PROJECT', repositoryId: 'repository-1', source: { kind: 'NOTICED', at: NOW } })];

  it('corrects a note in its place, and says only what the host confirmed of the agents', async () => {
    let now = notes;
    const saveBotNote = vi.fn(async ({ text }: { text: string }) => { now = [note('new', text), notes[1]!]; return { has: ['csv'], gets: ['page'] }; });
    await open('Memory', { work: { now: [makeWorkRow('csv', 'Export orders'), makeWorkRow('page', 'Landing page', { use: { ...makeWorkRow('x', 'x').use, agent: 'claude-agent-acp', model: 'opus-5.6' } })] } }, { listBotNotes: async () => now, saveBotNote });
    fireEvent.click(await screen.findByRole('button', { name: /^No tiny gray text/u }));
    expect(screen.getByText(/“i hate tiny gray text”/u)).toBeTruthy();
    // Escape takes back what was typed, and stores nothing.
    fireEvent.change(field('Note'), { target: { value: 'Something else' } });
    fireEvent.keyDown(field('Note'), { key: 'Escape' });
    expect(saveBotNote).not.toHaveBeenCalled();
    // The keys go on from the note, not from the top of the window.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^No tiny gray text/u }));

    fireEvent.click(screen.getByRole('button', { name: /^No tiny gray text/u }));
    fireEvent.change(field('Note'), { target: { value: 'No text under 14 px' } });
    fireEvent.keyDown(field('Note'), { key: 'Enter' });
    expect(await screen.findByText('Saved. Codex has it already, in Export orders. Opus hears it with its next step, in Landing page.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^No text under 14 px/u }));
  });

  it('never shows what a bot noticed as a wish of the person, until they keep it', async () => {
    const saveBotNote = vi.fn(async () => ({ has: [], gets: [] }));
    await open('Memory', {}, { listBotNotes: async () => notes, saveBotNote });
    fireEvent.click(await screen.findByRole('button', { name: /Tests need a database.*Monki picked this up/u }));
    press('Keep');
    expect(saveBotNote).toHaveBeenCalledWith({ id: 'db', scope: 'PROJECT', repositoryId: 'repository-1', text: 'Tests need a database' });
  });
});

const rule: BotRule = { id: 'rule', kind: 'Small fixes', repositoryIds: ['repository-1'], use: { agent: 'grok-acp', model: 'grok-5' }, backup: [{ agent: 'codex' }], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', createdAt: NOW, updatedAt: NOW };

it('changes one word of a rule and keeps the rest of it', async () => {
  const saveBotRule = vi.fn(async () => rule);
  await open('Agents', { page: { rules: [rule] } }, { saveBotRule, readBotAgents: async () => [{ agent: 'grok-acp', name: 'Grok', ready: true, can: [] }] });
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Kind of work' }), { key: 'Enter' });
  fireEvent.click(await screen.findByText('Tests'));
  expect(saveBotRule).toHaveBeenCalledWith({ id: 'rule', kind: 'Tests', repositoryIds: ['repository-1'], use: rule.use, backup: rule.backup });
  // A number that nobody named is not guessed.
  expect(await screen.findByText('Limit unknown')).toBeTruthy();
  expect(screen.queryByRole('meter')).toBeNull();
});

it('says who takes over as a part of the rule, which goes and comes with one press', async () => {
  const saveBotRule = vi.fn(async () => rule);
  await open('Agents', { page: { rules: [rule] } }, { saveBotRule });
  const steps = await screen.findByRole('button', { name: 'Steps for the rule about Small fixes' });
  expect(document.body.textContent).toMatch(/, or to .+ if Grok can’t\./u);
  fireEvent.keyDown(steps, { key: 'Enter' });
  fireEvent.click(await screen.findByText('Without a second agent'));
  const { use, repositoryIds } = rule;
  expect(saveBotRule).toHaveBeenCalledExactlyOnceWith({ id: 'rule', kind: 'Small fixes', repositoryIds, use, backup: [] });
});

describe('a new bot', () => {
  const project = (id: string, remotes: Repository['remotes'] = []) => ({ id, name: id, kind: 'FOLDER', status: 'AVAILABLE', remotes, path: `/work/${id}` }) as unknown as Repository;
  const hosted = project('website', [{ name: 'origin', url: 'https://github.com/a/b', direction: 'push' }]);
  const show = (step: string, repositories: Repository[], createBot = vi.fn(async () => ({ botId: 'new' }))) => {
    render(<NewBot client={testHost({ createBot })} step={step} bots={[makeBotReading().summary]} repositories={repositories} onStep={vi.fn()} onMade={vi.fn()} />);
    return createBot;
  };

  it('gets exactly the text that stands on the page', async () => {
    const createBot = show('factory', [project('storefront'), hosted]);
    expect(field('Purpose').value).toBe(BOT_TEMPLATES.find(({ id }) => id === 'factory')!.purpose);
    fireEvent.change(field('Purpose'), { target: { value: 'Fix one small thing a week.' } });
    press('Add Factory');
    await waitFor(() => expect(createBot).toHaveBeenCalledWith({ name: 'Factory', character: 'factory', purpose: 'Fix one small thing a week.', template: 'factory', repositoryIds: ['storefront'], every: 'WORKDAY', openAtMost: 3 }));
  });

  it('that reads pull requests begins only where a project has a Git host', () => {
    const createBot = show('reviewer', [project('storefront')]);
    press(/^Add Review/u);
    expect(createBot).not.toHaveBeenCalled();
    expect(screen.getByText('It needs a project with a Git host')).toBeTruthy();
  });
});

it('gives a lasting right only from its own row, and turns the bot off and on again there', async () => {
  const updateBot = vi.fn(async () => undefined);
  const beginBot = vi.fn(async () => undefined);
  const { summary, page } = makeBotReading({ page: { bot: makeBot({ always: ['PREVIEW'] }) } });
  const reads = { getBotLog: async () => [], listBotSaid: async () => [] };
  const host = testHost({ listBots: async () => [{ ...summary, state: 'ON' }], getBot: async () => ({ ...page, bot: { ...page.bot, state: 'ON' } }), readBotUsage: async () => ({ percent: 3 }), ...reads, updateBot, beginBot });
  const { unmount } = render(<BotSettings client={host} agents={undefined} projects={[]} onNewBot={vi.fn()} />);
  expect(await screen.findByText(/It used 3% of all tokens this week/u)).toBeTruthy();
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Without asking' }), { key: 'Enter' });
  // Merging is not among them.
  expect((await screen.findAllByRole('menuitemcheckbox')).map((item) => item.textContent)).toEqual(['Run previews', 'Push and open pull requests']);
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Push and open pull requests' }));
  expect(updateBot).toHaveBeenCalledWith({ botId: 'bot-1', always: ['PREVIEW', 'PUSH'] });
  fireEvent.click(screen.getByRole('switch', { name: 'Use Monki' }));
  expect(updateBot).toHaveBeenLastCalledWith({ botId: 'bot-1', state: 'OFF' });
  unmount();

  render(<BotSettings client={testHost({ listBots: async () => [{ ...summary, state: 'OFF' }], getBot: async () => ({ ...page, bot: { ...page.bot, state: 'OFF' } }), readBotUsage: async () => ({}), ...reads, beginBot })} agents={undefined} projects={[]} onNewBot={vi.fn()} />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use Monki' }));
  // It can have been turned off before it ever began, so it begins with a voice.
  expect(beginBot).toHaveBeenCalledWith({ botId: 'bot-1', noteIds: [] });
});

it('says which files stay out of a first commit, and puts none that may hold a password in by itself', async () => {
  const onSetUp = vi.fn(async () => undefined);
  render(<SetUpGitDialog onClose={vi.fn()} onSetUp={onSetUp} plan={{ kind: 'NO_GIT', folder: '/work/shop', files: 4, top: [{ name: 'src', folder: true, files: 3 }, { name: 'draft.md', files: 1 }], leftOut: [{ path: '.env', why: 'SECRET' }], doubtful: ['config.yml'] }} />);
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('.env')).toBeTruthy();
  expect(dialog.getByRole<HTMLInputElement>('checkbox', { name: /config\.yml/u }).checked).toBe(false);
  fireEvent.click(dialog.getByRole('checkbox', { name: 'draft.md' }));
  expect(dialog.getByText('3 files in the first commit')).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'Set up Git' }));
  await waitFor(() => expect(onSetUp).toHaveBeenCalledWith({ path: '/work/shop', leaveOut: ['draft.md'], putIn: [] }));
});
