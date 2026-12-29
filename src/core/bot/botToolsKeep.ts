import { REVIEWS, ruleSentence, workKinds } from '../../shared/botAgents';
import { BOT_LIMITS, type AnswerStep, type BotHabit, type BotNote, type BotSource, type Measure } from '../../shared/bot';
import { measureShape } from '../../shared/botShapes';
import { openQuestionOf } from './agentQuestion';
import type { BotAccess } from './BotAccess';
import type { BotAgents } from './BotAgents';
import type { BotAnswers } from './BotAnswers';
import { choiceOf } from './BotAgents';
import type { BotGoals } from './BotGoals';
import type { BotMemory } from './BotMemory';
import { givesPermission } from './givesPermission';
import type { BotPermissions } from './BotPermissions';
import { standsAt, type BotToolCall } from './BotToolCall';
import { QUESTION_LIMIT, type BotToolInputs } from './BotToolContract';
import { timeOf } from './botToolsRead';
import { beforeWords } from './botToolsWork';
import { oneLine } from './botPrompts';
import { Refusal } from './Refusal';

const HOUR = 60 * 60_000;
/** A permission has an end that is not further away. */
const LONGEST = 72 * HOUR;
/** A promise with a rhythm and no time comes at this hour. */
const MORNING = 9;
/** The card has its own way to put a question off, so one choice beside that is none. */
export const ONE_ANSWER = 'answers holds two or more real choices, or none if the person answers in words.';
const OWN_WORDS = 'the person\'s own words in quote, copied exactly, at least 12 characters';

export interface KeepingParts {
  access: BotAccess;
  agents: BotAgents;
  answers: BotAnswers;
  goals: BotGoals;
  memory: BotMemory;
  permissions: BotPermissions;
}

const fits = (measure: unknown) => { try { return Boolean(measureShape(measure, 'measure')); } catch { return false; } };
const flat = (text: string) => text.replace(/[\s\p{C}]+/gu, ' ').trim();

/** The tools with which a bot keeps something, and with which it speaks to the person. */
export const keepingTools = ({ access, agents, answers: presses, goals, memory, permissions }: KeepingParts) => {
  /** Where the person said it. What is asked next is `mayDo`, which gives nothing without it. */
  const source = async (call: BotToolCall, quote: string | undefined): Promise<Extract<BotSource, { kind: 'SAID' }> | undefined> => {
    const message = quote === undefined ? undefined : await memory.saidBy(call.bot, quote);
    return message && { kind: 'SAID', quote: quote!.trim(), messageId: message.id, taskId: message.taskId, at: message.createdAt };
  };

  return {
    async remember(call: BotToolCall, input: BotToolInputs['remember']) {
      const id = call.id('note');
      const { bots } = call.host.stores;
      const known = await bots.get('notes', id);
      if (known) return noted(call, known);
      if (input.about === 'PROJECT' && input.project === undefined) throw new Refusal('Which project is it about? Give project.');
      const project = input.about === 'PROJECT' ? call.project(input.project!) : undefined;
      const said = await source(call, input.quote);
      if (!project || input.quote !== undefined) {
        call.may('NOTE_ABOUT_PERSON', { quoted: said !== undefined }, `This needs ${OWN_WORDS}. If they did not say it, do not note it.`);
      }
      if (project) call.may('NOTE_ABOUT_PROJECT', { repositoryId: project.id }, 'This project is not one of yours.');
      const text = flat(input.text);
      if (givesPermission(text)) throw new Refusal('A permission is not a note. Use ask_permission.');
      const active = await bots.list('notes', { state: 'ACTIVE', repository_id: project?.id ?? null });
      const replaces = input.replaces === undefined ? undefined : call.find(input.replaces, 'n', await noteNames(await bots.list('notes', { state: 'ACTIVE' })), 'note');
      const old = replaces && await bots.get('notes', replaces);
      if (old && old.source.kind !== 'NOTICED' && !said) throw new Refusal(`The person wants what this note says, so only ${OWN_WORDS} can change it.`);
      try {
        const note = await memory.add({ id, text, ...(project ? { repositoryId: project.id } : {}), source: said ?? { kind: 'NOTICED', at: call.now }, ...(replaces ? { replaces } : {}), strangers: await call.heardStrangers() });
        await call.log({ kind: 'NOTE', words: text, note: project ? `Remembered for ${oneLine(project.name, 80)}` : 'Remembered for every project', undo: { kind: 'NOTE', id }, ...(project ? { repositoryId: project.id } : {}) });
        return noted(call, note);
      } catch (error) {
        // The list is full or has it already, so the bot sees what it can replace.
        if (!(error instanceof Error) || !active.length) throw error;
        const lines = await Promise.all(active.map(async (note) => `${await call.names.name('n', note.id)} ${oneLine(note.text, 240)}`));
        throw new Refusal(`${error.message}. Give one of these in replaces, or leave it:\n${lines.join('\n')}`);
      }
    },

    async forget(call: BotToolCall, input: BotToolInputs['forget']) {
      const { bots } = call.host.stores;
      const notes = await bots.list('notes');
      const id = call.find(input.note, 'n', await noteNames(notes), 'note');
      const note = notes.find((candidate) => candidate.id === id)!;
      if (note.state !== 'ACTIVE') return 'Forgotten.';
      call.may('NOTE_ABOUT_PERSON', { quoted: await source(call, input.quote) !== undefined }, `This needs ${OWN_WORDS}. Only the person takes a note back.`);
      await memory.forget(id, input.quote.trim());
      await call.log({ kind: 'NOTE', words: note.text, note: 'Forgotten', undo: { kind: 'FORGOTTEN', id } });
      return 'Forgotten.';
    },

    async set_rule(call: BotToolCall, input: BotToolInputs['set_rule']) {
      const id = call.id('rule');
      const kinds = [...workKinds(await call.host.stores.bots.list('rules', { state: 'ACTIVE' })), REVIEWS];
      const kind = kinds.find((candidate) => candidate.toLowerCase() === flat(input.kind).toLowerCase()) ?? flat(input.kind);
      if (await call.host.stores.bots.get('rules', id)) return 'Kept.';
      const projects = (input.projects ?? []).map((project) => call.project(project));
      const said = await source(call, input.quote);
      call.may('SET_RULE', { quoted: said !== undefined, forItself: !call.bot.main }, `A rule needs ${OWN_WORDS}.`);
      const where = projects.map((project) => project.id);
      if (input.remove) {
        const gone = await agents.dropRule(call.bot, kind, where);
        if (!gone.length) throw new Refusal(`There is no rule for ${kind}${where.length ? ' in these projects' : ''}.`);
        await call.log({ kind: 'NOTE', words: kind, note: 'Rule removed', undo: { kind: 'RULE', before: gone } });
        return 'The rule is gone.';
      }
      const kept = await agents.keepRule(call.bot, { id, kind, repositoryIds: where, use: input.use, backup: input.backup ?? [], source: said! });
      if ('refused' in kept) throw new Refusal(kept.refused);
      const { rule, nameOf, before } = kept;
      // Without its full stop, which its place in the chat sets.
      const words = ruleSentence(rule, { project: (id) => oneLine(projects.find((project) => project.id === id)!.name, 80), agent: nameOf }).map(({ text }) => text).join('').slice(0, -1);
      const named = projects.map(({ name }) => oneLine(name, 80));
      await call.log({
        kind: 'NOTE', words, note: named.length ? 'From now on' : 'From now on in every project', undo: { kind: 'RULE', id, before }
      });
      return `Kept for ${named.length ? named.join(', ') : 'all projects'}${rule.botId ? ', for your own work' : ''}. ${words}.`;
    },

    async set_habit(call: BotToolCall, input: BotToolInputs['set_habit']) {
      const to = input.to.trim().toUpperCase();
      const change = habit(input.what, to);
      call.may('CHANGE_BOT', { habit: true, quoted: await source(call, input.quote) !== undefined, forItself: true }, `This needs ${OWN_WORDS}.`);
      if (input.what === 'REVIEWS' && to === 'OFF') throw new Refusal('Only the person turns reviews off, because the app then merges less by itself. Tell them: Settings, Bots.');
      const [what] = Object.keys(change) as Array<keyof BotHabit>;
      const before = { [what!]: call.bot[what!] } as BotHabit;
      if (before[what!] === change[what!]) return 'Kept.';
      await call.host.stores.bots.change(call.bot.id, (bot) => ({ ...bot, ...change }));
      await call.log({ kind: 'NOTE', words: habitWords(change), note: 'From now on', undo: { kind: 'HABIT', is: change, before } });
      call.host.changed({ botId: call.bot.id, what: 'WORK' });
      return 'Kept.';
    },

    async promise(call: BotToolCall, input: BotToolInputs['promise']) {
      const id = call.id('promise');
      const { bots } = call.host.stores;
      const open = await bots.list('promises', { bot_id: call.bot.id, state: 'OPEN' });
      if (input.drop !== undefined) {
        const dropped = open.find((promise) => promise.id === call.find(input.drop!, 'r', open.map(({ id: known, words }) => ({ kind: 'r', id: known, name: words })), 'open promise'))!;
        // One that was kept today is not over: a rhythm goes on until the person ends it.
        if (dropped.every && !call.personsWords.length) throw new Refusal('This one comes again by itself, and nothing is to be done for that. Only the person ends it. If it has no use any more, ask them.');
        await call.step('PROMISED', []);
        await goals.drop(dropped);
        await call.log({ kind: 'PROMISE', words: dropped.words, note: 'Taken back' });
        return 'Taken back.';
      }
      if (open.length >= BOT_LIMITS.openPromises && !open.some((promise) => promise.id === id)) throw new Refusal(`You have ${BOT_LIMITS.openPromises} open promises. Take one back with drop first.`);
      const known = await bots.get('promises', id);
      if (known) return kept(call, id, known.dueAt, known.afterTaskId !== undefined);
      const after = input.after === undefined ? undefined : call.task(input.after);
      const project = input.watch && call.project(input.watch.project);
      if (!input.at && !input.every && !after) throw new Refusal('When? Give at, every or after.');
      const dueAt = input.at ? timeOf(input.at, 'at') : after && !input.every ? call.now : nextMorning(call.now, input.every!);
      if (input.at && dueAt <= call.now) throw new Refusal('at is a time that has passed. Give a later one.');
      const words = flat(input.words);
      await call.step('PROMISED', [], { note: words.slice(0, 160) });
      await goals.promise(call.bot, {
        id, words, dueAt, ...(after ? { afterTaskId: after.id } : {}), ...(input.every ? { every: input.every } : {}), ...(project ? { watch: { repositoryId: project.id, kind: input.watch!.kind, since: call.now } } : {})
      });
      await call.log({ kind: 'PROMISE', words, note: after ? 'When its task is done' : `For ${call.when(dueAt)}` });
      return kept(call, id, dueAt, after !== undefined);
    },

    async propose_goal(call: BotToolCall, input: BotToolInputs['propose_goal']) {
      const id = call.id('goal');
      if (!await call.host.stores.bots.get('goals', id)) {
        const project = call.project(input.project);
        call.mayOrAsks('SET_GOAL', { repositoryId: project.id }, 'You cannot propose a goal.');
        const measure = input.measure && Object.fromEntries(Object.entries(input.measure).filter(([, value]) => value !== undefined));
        if (measure && !fits(measure)) throw new Refusal('measure is PAGE with path, COUNT with words and perhaps in, MAIN, ISSUES with perhaps label, or MERGED.');
        if ((measure === undefined) !== (input.target === undefined)) throw new Refusal('measure and target go together: give both, or none.');
        await goals.propose(call.bot, {
          id, title: call.lineForPerson(input.title, 'title', 100), good: input.good.trim(), repositoryId: project.id, looks: input.looks, then: input.then, ends: input.ends,
          ...(measure ? { measure: measure as Measure, target: input.target! } : {})
        }, call.id('question'));
      }
      return `The card stands under your answer. Goal ${await call.names.name('g', id)} begins when the person presses.`;
    },

    async goal_result(call: BotToolCall, input: BotToolInputs['goal_result']) {
      const own = await call.host.stores.bots.list('goals', { bot_id: call.bot.id, state: 'ACTIVE' });
      const goal = own.find(({ id }) => id === call.find(input.goal, 'g', own.map((candidate) => ({ kind: 'g', id: candidate.id, name: candidate.title })), 'goal'))!;
      const proposal = input.propose && { id: call.id('proposal'), title: flat(input.propose.title), brief: input.propose.brief.trim() };
      if (proposal && goal.proposal && goal.proposal.id !== proposal.id) throw new Refusal('This goal has a proposal that waits for the person. Leave propose out.');
      if (proposal && goal.then === 'START') throw new Refusal('The person wants no suggestion for this goal, but the work. Start one task with start_task and this goal, then end the look without propose.');
      if (proposal && call.led.some(({ goalId }) => goalId === goal.id)) throw new Refusal('A task works on this goal already. Leave propose out.');
      const line = call.lineForPerson(input.line, 'line', 160);
      await goals.result(goal, { state: input.state, line, from: input.from }, proposal);
      await call.log({ kind: 'GOAL', repositoryId: goal.repositoryId, words: goal.title, note: line });
      return proposal ? 'Kept. The proposal waits for the person.' : 'Kept.';
    },

    async decide(call: BotToolCall, input: BotToolInputs['decide']) {
      const id = call.id('decision');
      if ((await call.host.stores.bots.logPage(call.bot.id)).some(({ undo }) => undo?.kind === 'DECISION' && undo.id === id)) return 'Kept.';
      const task = input.task === undefined ? undefined : call.task(input.task);
      const words = call.lineForPerson(input.text, 'text', 200);
      await call.log({
        kind: 'DECIDED', words, note: `${call.bot.name} decided this`, undo: { kind: 'DECISION', id }, ...(input.or?.length ? { or: input.or.map(flat) } : {}), ...(task ? { taskId: task.id, repositoryId: task.repositoryId } : {})
      });
      return 'Kept.';
    },

    async ask_person(call: BotToolCall, input: BotToolInputs['ask_person']) {
      const { bots } = call.host.stores;
      if (input.withdraw !== undefined) {
        const own = await bots.list('questions', { bot_id: call.bot.id });
        const name = oneLine(input.withdraw, 40);
        await presses.withdraw(call.find(input.withdraw, 'q', own.map(({ id: known, words }) => ({ kind: 'q', id: known, name: words })), 'question of yours'));
        return `${name} is taken back, and its card is gone. Nothing was asked.`;
      }
      if (input.question === undefined || input.answers === undefined) throw new Refusal(`${input.question === undefined ? 'question' : 'answers'} is missing.`);
      const id = call.id('question');
      if (!await bots.get('questions', id)) {
        if ((await bots.list('questions', { bot_id: call.bot.id, state: 'OPEN' })).length >= BOT_LIMITS.openQuestions) throw new Refusal(`${BOT_LIMITS.openQuestions} questions wait for the person already. Decide this one yourself, or go on without it.`);
        const words = call.lineForPerson(input.question, 'question', QUESTION_LIMIT);
        const answers = input.answers.map((answer) => call.lineForPerson(answer, 'answers', 80));
        if (answers.length === 1) throw new Refusal(ONE_ANSWER);
        if (input.proposal !== undefined && input.proposal >= answers.length) throw new Refusal('proposal is the place of one of the answers, from 0.');
        if (input.sides && input.sides.length === 1) throw new Refusal('sides holds two ways, or leave it out.');
        // The answer counts for the change that the person sees here.
        if (input.task !== undefined) await call.freshen(call.own(input.task).task);
        const own = input.task === undefined ? undefined : call.own(input.task);
        const waits = (input.waits ?? []).map((task) => call.task(task).id);
        if (own && answers.length && input.then?.length !== answers.length) throw new Refusal(`then needs one step for each of the ${answers.length} answers, so that the press works at once. With WRITE give the whole message to the agent.`);
        const then = own && input.then?.map((step, index) => stepOf(step, index));
        const agentAsks = own && openQuestionOf(call.all, own.task.id)?.id;
        // The press sends them without another turn.
        if (own && then?.some(({ do: does }) => does === 'WRITE' || does === 'GIVE')) await beforeWords(call, own.lead, access);
        await bots.save('questions', {
          id, botId: call.bot.id, waits, kind: 'QUESTION', words, answers, ...(own ? { taskId: own.task.id, askedOn: standsAt(own.reading) } : {}), ...(input.proposal === undefined ? {} : { proposal: input.proposal }),
          ...(then?.length ? { then } : {}), ...(input.sides?.length ? { sides: input.sides.map((side) => ({ title: call.lineForPerson(side.title, 'sides', 60), words: call.lineForPerson(side.words, 'sides', 120) })) } : {}),
          ...(input.why ? { lines: call.lineForPerson(input.why, 'why', 200) } : {}), ...(agentAsks ? { about: { agentAsks } } : {}), state: 'OPEN', createdAt: call.now, updatedAt: call.now
        });
        call.host.changed({ botId: call.bot.id, what: 'QUESTION' });
      }
      return `Question ${await call.names.name('q', id)} stands above the field.`;
    },

    async tell_person(call: BotToolCall, input: BotToolInputs['tell_person']) {
      const { bots, tasks } = call.host.stores;
      const id = call.id('said');
      if (await bots.get('said', id)) return 'Shown.';
      if (call.personsWords.length) throw new Refusal('The person wrote this message and reads your answer. Say it there.');
      if (input.task !== undefined) call.task(input.task);
      const text = call.forPerson(input.text, 'text', 1_500);
      const read = (await tasks.listChatMessages(call.bot.taskId)).filter((message) => message.runId === call.turn.run.id);
      await bots.save('said', { id, botId: call.bot.id, runId: call.turn.run.id, afterOrder: Math.max(0, ...read.map(({ order }) => order)), at: call.now, text });
      call.host.changed({ botId: call.bot.id, what: 'WORK' });
      return 'Shown.';
    },

    async ask_permission(call: BotToolCall, input: BotToolInputs['ask_permission']) {
      const id = call.id('permission');
      if (!await call.host.stores.bots.get('permissions', id)) {
        const projects = input.projects.map((project) => call.project(project));
        call.mayOrAsks('GIVE_PERMISSION', {}, 'You cannot ask for a permission now.');
        const until = timeOf(input.until, 'until');
        const left = Date.parse(until) - Date.parse(call.now);
        if (left <= 0 || left > LONGEST) throw new Refusal('until is a time in the next 72 hours, for example tomorrow at 09:00.');
        await permissions.ask(call.bot, { id, acts: [...new Set(input.acts)], repositoryIds: [...new Set(projects.map((project) => project.id))], endsAt: until });
      }
      return 'The card stands under your answer. Nothing is allowed before the person presses it.';
    }
  };
};

/** What the press on an answer will do. */
function stepOf({ do: does, message, use, handover }: NonNullable<BotToolInputs['ask_person']['then']>[number], index: number): AnswerStep {
  switch (does) {
    case 'WRITE':
      if (!message) throw new Refusal(`then[${index}] writes to the agent, so it needs message.`);
      return { do: 'WRITE', message: message.trim() };
    case 'GIVE':
      if (!use || !handover) throw new Refusal(`then[${index}] gives the task to an agent, so it needs use and handover.`);
      return { do: 'GIVE', use: choiceOf(use), handover: handover.trim() };
    default: return { do: does };
  }
}

/** A habit as the person reads it under the answer. */
function habitWords({ tells, leaves, reviews }: BotHabit): string {
  if (tells) return { QUESTIONS_AND_RESULTS: 'notices for questions and results', QUESTIONS: 'notices for questions only', NOTHING: 'no notices' }[tells];
  return leaves !== undefined ? `${leaves}% of each limit stays for you` : reviews ? 'every change is reviewed' : 'not every change is reviewed';
}

function habit(what: BotToolInputs['set_habit']['what'], to: string): BotHabit {
  if (what === 'NOTICES') {
    if (to !== 'QUESTIONS_AND_RESULTS' && to !== 'QUESTIONS' && to !== 'NOTHING') throw new Refusal('to is QUESTIONS_AND_RESULTS, QUESTIONS or NOTHING.');
    return { tells: to };
  }
  if (what === 'LEAVES') {
    const percent = /^(\d{1,3})\s*%?$/u.exec(to)?.[1];
    if (percent === undefined || Number(percent) > 100) throw new Refusal('to is a percentage from 0 to 100.');
    return { leaves: Number(percent) };
  }
  if (to !== 'ON' && to !== 'OFF') throw new Refusal('to is ON or OFF.');
  return { reviews: to === 'ON' };
}

async function noteNames(notes: readonly BotNote[]) {
  return notes.map(({ id, text }) => ({ kind: 'n' as const, id, name: text }));
}

async function noted(call: BotToolCall, note: BotNote): Promise<string> {
  const name = await call.names.name('n', note.id);
  const project = note.repositoryId && call.projects.find(({ id }) => id === note.repositoryId)?.name;
  return `Noted ${name}, ${project ? `for ${oneLine(project, 80)} only` : 'for all projects'}${note.source.kind === 'NOTICED' ? ', as something that nobody checked' : ''}.${note.strangers ? ' You have read words of strangers, so no agent gets it before the person keeps it.' : ''}`;
}

async function kept(call: BotToolCall, id: string, dueAt: string, after: boolean): Promise<string> {
  return `Kept as ${await call.names.name('r', id)}. The app wakes you ${after ? 'when that task is done' : `then: ${call.when(dueAt)}`}.`;
}

/** The next morning that the rhythm has. A week begins with its Monday. */
function nextMorning(now: string, every: NonNullable<BotToolInputs['promise']['every']>): string {
  const at = new Date(now);
  at.setHours(MORNING, 0, 0, 0);
  const fits = () => at.toISOString() > now && (every === 'DAY' || (every === 'WEEK' ? at.getDay() === 1 : at.getDay() !== 0 && at.getDay() !== 6));
  while (!fits()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}
