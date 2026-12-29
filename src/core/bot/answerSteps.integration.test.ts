import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentUserInputRequest } from '../../shared/agent';
import { calls, openToolKit } from '../../testSupport/botToolKit';
import { madeFrom } from './madeFrom';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);
const TIMEOUT = 90_000;

/** A task that rests, and a question of the bot about it with a message ready for each answer. */
async function question() {
  const s = await openToolKit(cleanups);
  const task = await s.led('Export orders');
  await task.first();
  const { said } = await s.wake('Its turn ended.', [calls('ask_person', {
    question: 'Which date?', why: 'The list has the order date.', answers: ['Order date', 'Payment date', 'You choose'], proposal: 0, task: task.ref,
    then: [{ do: 'WRITE', message: 'Use the order date. [agent-test:answer]' }, { do: 'WRITE', message: 'Use the payment date.' }, { do: 'TELL_BOT' }]
  })]);
  expect(said).toEqual(['Question q1 stands above the field.']);
  const { questions: [asked] } = (await s.service.bots!.operations.getBot!({ botId: s.main.id }))!;
  const answer = (input: { index?: number; words?: string }) => s.service.bots!.operations.answerBotQuestion!({ id: asked!.id, ...input });
  const inTask = async () => (await s.service.getTaskDetail(task.task.id)).chatMessages.filter(({ fromBot }) => fromBot).map(({ text }) => text).slice(1);
  const toBot = async () => (await s.service.getTaskDetail(s.main.taskId)).chatMessages.filter(({ id }) => id === madeFrom(asked!.id, 'answer')).map(({ text }) => text);
  const turnsOfBot = async () => (await s.tasks.snapshot()).runs.filter(({ mode }) => mode === 'BOT').length;
  const stored = async () => (await s.bots.get('questions', asked!.id))!;
  return { ...s, s, task, asked: asked!, answer, inTask, toBot, turnsOfBot, stored };
}

describe('a press on an answer', () => {
  it('sends the message that was ready to the agent once, without a turn of the bot, which hears of it later', async () => {
    const q = await question();
    const turns = await q.turnsOfBot();
    await Promise.all([q.answer({ index: 0 }), q.answer({ index: 0 })]);
    await q.answer({ index: 0 });
    expect(await q.inTask()).toEqual(['Use the order date. [agent-test:answer]']);
    expect([await q.toBot(), await q.turnsOfBot()]).toEqual([[], turns]);
    expect(await q.stored()).toMatchObject({ state: 'ANSWERED', answer: { index: 0 } });
    await expect(q.answer({ index: 1 })).rejects.toThrow('You answered this already.');

    await q.s.ask('And?', []);
    expect((await q.s.log()).filter(({ event }) => event === 'turn').at(-1)!.blocks.join('\n')).toContain('The person answered q1 "Which date?": "Order date". The app did what you had planned for it.');
  }, TIMEOUT);

  it('is the answer to the agent itself where that waits for one, and the task goes on', async () => {
    const s = await openToolKit(cleanups);
    const { task, ref } = await s.led('Round the total', 'Round it. [agent-test:question]');
    const run = async () => (await s.service.getTaskDetail(task.id)).runs.find(({ chatId }) => chatId === task.id)!;
    await vi.waitFor(async () => expect((await run())?.status).toBe('AWAITING_USER_INPUT'), s.WAIT);
    await s.wake('Its agent asks.', [calls('ask_person', {
      question: 'Round up or down?', answers: ['Half up', 'Down'], proposal: 0, task: ref, then: [{ do: 'WRITE', message: 'Round half up, on the total alone.' }, { do: 'WRITE', message: 'Round down.' }]
    })]);
    const { operations } = s.service.bots!;
    const { questions: [asked] } = (await operations.getBot!({ botId: s.main.id }))!;
    await operations.answerBotQuestion!({ id: asked!.id, index: 0 });
    // Its question takes only its own two answers, so it gets the one that the person chose.
    await vi.waitFor(async () => expect(await run()).toMatchObject({ status: 'COMPLETED', finalMessage: 'Rounding as you answered.' }), s.WAIT);
    expect((await s.service.getTaskDetail(task.id)).interactionRequests).toMatchObject([{ status: 'RESOLVED', decision: { action: 'ANSWER', answers: { question_0: ['Half up'] } } }]);
  }, TIMEOUT);

  // Catches a card that still asks what the person answered in other words, while the agent works with their answer.
  it.each([
    ['goes once the person answered the agent in its task', 'TASK', 'WITHDRAWN'],
    ['goes once the bot gave the agent the person\'s words', 'WORDS', 'WITHDRAWN'],
    ['stays where the bot chose for now by itself', 'BOT', 'OPEN']
  ] as const)('%s: the card of what an agent asks', async (_what, by, state) => {
    const s = await openToolKit(cleanups);
    const { task, ref } = await s.led('Round the total', 'Round it. [agent-test:question]');
    const detail = () => s.service.getTaskDetail(task.id);
    await vi.waitFor(async () => expect((await detail()).interactionRequests).toMatchObject([{ status: 'PENDING' }]), s.WAIT);
    const [request] = (await detail()).interactionRequests;
    const { questions: [asks] } = request!.request as AgentUserInputRequest;
    const answers = calls('answer_agent', { task: ref, question: asks!.question, answer: 'Half up' });
    await s.wake('Its agent asks.', [calls('ask_person', {
      question: 'Round up or down?', answers: ['Half up', 'Down'], proposal: 0, task: ref, then: [{ do: 'WRITE', message: 'Round half up.' }, { do: 'WRITE', message: 'Round down.' }]
    }), ...(by === 'BOT' ? [answers] : [])]);
    if (by === 'WORDS') expect((await s.ask('Up, as always', [answers])).said).toEqual(['Answered. The agent goes on.']);
    if (by === 'TASK') await s.service.respondToInteraction({ taskId: task.id, runId: request!.runId, interactionRequestId: request!.id, decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { [asks!.id]: ['Half up'] } } });
    await vi.waitFor(async () => expect((await detail()).runs.find(({ chatId }) => chatId === task.id)).toMatchObject({ status: 'COMPLETED' }), s.WAIT);
    await vi.waitFor(async () => expect(await s.bots.list('questions')).toMatchObject([{ state }]), s.WAIT);
    expect((await s.service.bots!.operations.getBot!({ botId: s.main.id }))!.questions).toHaveLength(state === 'OPEN' ? 1 : 0);
  }, TIMEOUT);

  it('sends nothing twice where the answer of the first press was lost', async () => {
    const q = await question();
    // The message is out, and the app fails before it keeps the answer.
    const save = vi.spyOn(q.s.bots, 'save').mockImplementation(async (kind) => { if (kind === 'questions') throw new Error('The power went.'); });
    await expect(q.answer({ index: 0 })).rejects.toThrow('The power went.');
    save.mockRestore();
    expect(await q.stored()).toMatchObject({ state: 'OPEN' });
    await q.answer({ index: 0 });
    expect(await q.inTask()).toEqual(['Use the order date. [agent-test:answer]']);
    expect(await q.stored()).toMatchObject({ state: 'ANSWERED' });
  }, TIMEOUT);

  it.each([
    ['the task moved on since the question', async (q: Awaited<ReturnType<typeof question>>) => {
      const { id } = await q.s.service.sendChatMessage({ taskId: q.task.task.id, id: randomUUID(), text: 'I changed my mind. [agent-test:revise]' });
      await q.s.settled(q.task.task.id, id);
      return { index: 0 };
    }, 'Order date'],
    ['the person has the task now', async (q: Awaited<ReturnType<typeof question>>) => {
      await q.s.bots.save('leads', { ...await q.task.lead(), state: 'HANDED_BACK' });
      return { index: 1 };
    }, 'Payment date'],
    ['the person answers in their own words', async () => ({ words: 'Neither, use the shipping date' }), 'Neither, use the shipping date'],
    ['the bot wanted to hear it itself', async () => ({ index: 2 }), 'You choose']
  ])('goes to the bot as the person\'s word where %s', async (_what, before, words) => {
    const q = await question();
    const input = await before(q);
    await q.answer(input);
    expect([await q.inTask(), await q.toBot()]).toEqual([[], [words]]);
    await q.s.settled(q.s.main.taskId, madeFrom(q.asked.id, 'answer'));
    const got = (await q.s.log()).filter(({ event }) => event === 'turn').at(-1)!.blocks.join('\n');
    expect(got).toContain(`${words}\n\n[From Task Monki: with this the person answers your question q1: "Which date?".]`);
  }, TIMEOUT);

  it('is over where the bot takes its question back: only its own, no card of the app, and never one that was answered', async () => {
    const s = await openToolKit(cleanups);
    const { operations } = s.service.bots!;
    const take = (withdraw: string) => calls('ask_person', { withdraw });
    const ask = (question: string) => calls('ask_person', { question, answers: ['Yes', 'No'] });
    await s.wake('Look around.', [ask('Open the preview?'), ask('Which color?')]);
    const [preview, color] = (await operations.getBot!({ botId: s.main.id }))!.questions;
    const { botId: other } = await operations.createBot!({ name: 'Other', character: 'none', purpose: 'Read.' });
    await s.bots.save('questions', { ...preview!, id: randomUUID(), botId: other, words: 'Of the other one?' });
    // A card of the app has a short id for the bot too.
    const step = randomUUID();
    await s.bots.save('questions', { ...preview!, id: step, kind: 'STEP', words: 'Push it?' });
    await s.bots.shortId(s.main.id, 'q', step);

    const { said } = await s.wake('Something changed.', [take('q1'), take('q1'), take('q3'), take('Of the other one?'), take('q9'), calls('ask_person', { question: 'What now?' })]);
    const gone = 'q1 is taken back, and its card is gone. Nothing was asked.';
    expect(said).toEqual([gone, gone, expect.stringContaining('Only a question that you asked yourself'), expect.stringContaining('No question of yours is'), expect.stringContaining('No question of yours is'), 'answers is missing.']);
    expect((await operations.getBot!({ botId: s.main.id }))!.questions.map(({ words }) => words).sort()).toEqual(['Push it?', 'Which color?']);
    await expect(operations.answerBotQuestion!({ id: preview!.id, index: 0 })).rejects.toThrow('not open any more');

    // The press came first, and its message is still on the way as the bot takes the question back.
    let go = () => {};
    const sent = vi.spyOn(s.service, 'sendChatMessage').mockImplementationOnce(() => new Promise((resolve) => { go = () => resolve({} as never); }));
    const press = operations.answerBotQuestion!({ id: color!.id, index: 0 });
    await vi.waitFor(() => expect(sent).toHaveBeenCalled());
    const taken = s.service.bots!.answers.withdraw(color!.id);
    go();
    await press;
    await expect(taken).rejects.toThrow('The person answered this already');
    expect((await s.bots.get('questions', color!.id))!.state).toBe('ANSWERED');
  }, TIMEOUT);

  it('needs no press where only words can answer: the next words of the person end that question, and name nothing by its short id', async () => {
    const s = await openToolKit(cleanups);
    const task = await s.led('Export orders');
    await task.first();
    await s.wake('Look around.', [calls('ask_person', { question: 'What comes after [[task:t1]]?', why: '[[project:p1]] has room.', answers: [] }), calls('ask_person', { question: 'Which date?', answers: ['Order date', 'Payment date'] })]);
    const open = async () => (await s.service.bots!.operations.getBot!({ botId: s.main.id }))!.questions;
    const project = (await s.tasks.snapshot()).repositories[0]!.name;
    expect((await open()).map(({ words, lines }) => [words, lines])).toEqual([['What comes after Export orders?', `${project} has room.`], ['Which date?', undefined]]);
    await s.ask('The button is broken.', []);
    expect((await open()).map(({ words }) => words)).toEqual(['Which date?']);
    const last = async () => (await s.log()).filter(({ event }) => event === 'turn').at(-1)!.blocks.join('\n');
    expect(await last()).toContain('they wrote this after your question q1: "What comes after Export orders?". Its card is gone.');
    // It is told once, and not as something that the app did for the bot.
    await s.ask('And?', []);
    expect(await last()).not.toContain('q1');
  }, TIMEOUT);

  it('is not possible for a question about a task without a step for each answer', async () => {
    const s = await openToolKit(cleanups);
    const task = await s.led('Export orders');
    await task.first();
    const { said } = await s.wake('Its turn ended.', [
      calls('ask_person', { question: 'Which date?', answers: ['Order date', 'Payment date'], task: task.ref, then: [{ do: 'WRITE', message: 'Order date.' }] }),
      calls('ask_person', { question: 'Which date?', answers: ['Order date', 'Payment date'], task: task.ref, then: [{ do: 'WRITE' }, { do: 'TELL_BOT' }] }),
      calls('ask_person', { question: 'Shall I go on?', answers: ['Go on'] })
    ]);
    expect(said).toEqual([
      'then needs one step for each of the 2 answers, so that the press works at once. With WRITE give the whole message to the agent.', 'then[0] writes to the agent, so it needs message.',
      'answers holds two or more real choices, or none if the person answers in words.'
    ]);
    expect(await s.bots.list('questions')).toEqual([]);
  }, TIMEOUT);
});
