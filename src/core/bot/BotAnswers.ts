import type { AgentUserInputRequest } from '../../shared/agent';
import { isAsked, type AnswerStep, type Bot, type BotQuestion } from '../../shared/bot';
import type { InteractionRequestRecord } from '../../shared/contracts';
import type { AnswerBotQuestionRequest, BotAnswerResult } from '../../shared/host/operations/bots';
import { insteadOf } from '../../shared/botSteps';
import type { BotOperations } from '../../shared/host/operations';
import { UserFacingError } from '../../shared/userFacingError';
import { answerAgent, answersTo, openQuestionOf } from './agentQuestion';
import type { BotAgents } from './BotAgents';
import type { BotGoals } from './BotGoals';
import { BotPart, type BotHost } from './BotHost';
import type { BotLooks } from './BotLooks';
import type { BotSteps } from './BotSteps';
import type { BotWork } from './BotWork';
import { readLead } from './leadFacts';
import { isKept, stillStands } from './keptChange';
import { madeFrom } from './madeFrom';
import { Refusal } from './Refusal';
import { standsAt } from './BotToolCall';

/** What a press on an answer does. The bot wrote the message for each when it asked, so no model stands between the press and the work. */
export class BotAnswers extends BotPart {
  override readonly operations: Partial<BotOperations> = {
    answerBotQuestion: (input) => this.answer(input),
    putOffQuestion: ({ id, until }) => this.putOff(id, until),
    changeBotDecision: ({ seq, to }) => this.inTurn(`decision ${seq}`, () => this.changeDecision(seq, to)),
    undoBotChange: ({ seq }) => this.inTurn(`change ${seq}`, () => this.undoChange(seq))
  };
  /** The presses on each question or decision, one after the other: two of them at once are one answer. */
  private readonly presses = new Map<string, Promise<unknown>>();

  constructor(host: BotHost, private readonly agents: BotAgents, private readonly work: BotWork, private readonly goals: BotGoals, private readonly steps: BotSteps, private readonly looks: BotLooks) {
    super(host);
  }

  private answer(input: AnswerBotQuestionRequest): Promise<BotAnswerResult> {
    return this.inTurn(input.id, () => this.answerNow(input));
  }

  /** The bot takes back a question of its own. It waits for a press on it, which wins. What the app asks for is not the bot's to end. */
  withdraw(id: string): Promise<void> {
    return this.inTurn(id, async () => {
      const { bots } = this.host.stores;
      const question = await bots.get('questions', id);
      if (question?.kind !== 'QUESTION') throw new Refusal('Only a question that you asked yourself can be taken back. The person answers this card, or leaves it.');
      if (question.state === 'WITHDRAWN') return;
      if (!isAsked(question)) throw new Refusal('The person answered this already, so it cannot be taken back. Go by their answer.');
      await bots.save('questions', { ...question, state: 'WITHDRAWN', updatedAt: this.host.now().toISOString() });
      this.host.changed({ botId: question.botId, what: 'QUESTION' });
    });
  }

  private inTurn<T>(id: string, act: () => Promise<T>): Promise<T> {
    const press = (this.presses.get(id) ?? Promise.resolve()).catch(() => undefined).then(act);
    this.presses.set(id, press);
    return press.finally(() => {
      if (this.presses.get(id) === press) this.presses.delete(id);
    });
  }

  /** Another way than the one that the bot chose is the person's own word, so it goes to the bot as their message. */
  private async changeDecision(seq: number, to: string): Promise<void> {
    const { bots } = this.host.stores;
    const entry = await bots.logEntry(seq);
    const bot = entry?.kind === 'DECIDED' ? (await bots.bots()).find(({ id }) => id === entry.botId) : undefined;
    if (!entry || !bot) throw new UserFacingError('This decision is gone.');
    if (bot.state !== 'ON') throw new UserFacingError(`${bot.name} is off.`);
    const wanted = to.trim();
    if (entry.changed) {
      if (entry.changed.to === wanted) return;
      throw new UserFacingError('You changed this already.');
    }
    // The words are in the id: the same press again after a lost answer sends nothing twice.
    const id = madeFrom(bot.id, 'decision', String(seq), wanted);
    await this.host.work.sendChatMessage({ taskId: bot.taskId, id, text: insteadOf(entry.words, wanted) }, {});
    await bots.changeLog(seq, (kept) => ({ ...kept, changed: { to: wanted, at: this.host.now().toISOString() } }));
    this.host.changed({ botId: bot.id, what: 'WORK' });
  }

  /** Puts a rule or a habit back as it was before the bot kept it. The same press a second time does nothing. */
  private async undoChange(seq: number): Promise<void> {
    const { bots } = this.host.stores;
    const entry = await bots.logEntry(seq);
    const bot = entry && (await bots.bots()).find(({ id }) => id === entry.botId);
    if (!bot || !isKept(entry.undo)) throw new UserFacingError('This change is gone.');
    if (entry.changed) return;
    const { undo } = entry;
    if (!await stillStands(bots, bot, undo)) throw new UserFacingError('This changed since. Change it under Agents or in Settings.');
    if (undo.kind === 'RULE') await this.agents.undoRule(undo);
    else await bots.change(bot.id, (current) => ({ ...current, ...undo.before }));
    await bots.changeLog(seq, (kept) => ({ ...kept, changed: { to: 'Undone', at: this.host.now().toISOString() } }));
    this.host.changed({ botId: bot.id, what: 'RULE' });
  }

  private async answerNow({ id, index, words, taskIds }: AnswerBotQuestionRequest): Promise<BotAnswerResult> {
    const { bots } = this.host.stores;
    const question = await bots.get('questions', id);
    if (!question || question.state === 'WITHDRAWN') throw new UserFacingError('This question is not open any more.');
    // A step has answers of the app, and only they give a right. An answer to a question of the bot never does.
    if (question.kind === 'STEP') return this.steps.press(question, index).then(() => ({}));
    if (question.kind === 'PERMISSION') throw new UserFacingError('This card is answered where it stands.');
    const forLook = question.kind === 'BROWSER' || question.kind === 'PREVIEW';
    if ((index === undefined) === (words === undefined) || (forLook && index === undefined) || (index !== undefined && question.answers[index] === undefined)) throw new UserFacingError('Choose an answer or write one.');
    const open = question.about?.openTaskIds;
    if (taskIds && !(open && index === 0 && taskIds.length)) throw new UserFacingError('Choose the tasks once more.');
    if (question.state === 'ANSWERED') {
      if (question.answer?.index === index && question.answer?.words === words) return {};
      throw new UserFacingError('You answered this already.');
    }
    const bot = (await bots.bots()).find((candidate) => candidate.id === question.botId);
    if (!bot) throw new UserFacingError('This bot is gone.');
    if (forLook) return this.looks.cards.answer(question, index!);
    // What goes out has an id of its question, so a press that comes again after a lost answer sends nothing twice.
    const message = madeFrom(id, 'answer');
    const step = index === undefined ? undefined : question.then?.[index];
    // The second answer on the card of a goal is the yes. Words of their own are for the bot, and begin and end nothing.
    if (question.kind === 'GOAL') await this.goals.answerCard(question.about!.goalId!, index === 1);
    if (question.kind === 'PROPOSAL') await this.goals.answerProposal({ goalId: question.about!.goalId!, proposalId: id, ...(index === undefined ? {} : { start: index === 1 }) });
    if (open && index !== undefined) {
      if (index === 0) await this.work.lookAfter(bot, taskIds ? open.filter((task) => taskIds.includes(task)) : open, message);
    } else if (question.kind !== 'QUESTION' ? words !== undefined : !step || !await this.does(bot, question, step, message, question.answers[index!]!)) {
      await this.host.work.sendChatMessage({ taskId: bot.taskId, id: message, text: words ?? question.answers[index!]! }, {});
    }
    const at = this.host.now().toISOString();
    await bots.save('questions', { ...question, state: 'ANSWERED', answer: { ...(index === undefined ? { words: words! } : { index }), at }, updatedAt: at });
    this.host.changed({ botId: bot.id, what: 'QUESTION' });
    return {};
  }

  /** Does the step in the task. Not where the task moved on since the question, or went to somebody else: then the bot decides with the person's answer. */
  private async does(bot: Bot, question: BotQuestion, step: AnswerStep, message: string, chosen: string): Promise<boolean> {
    if (step.do === 'TELL_BOT' || !question.taskId) return false;
    if (step.do === 'WAIT') return true;
    if (step.do === 'SIGN_IN') throw new UserFacingError('Sign in to the agent. The task goes on by itself then.');
    const { bots, tasks } = this.host.stores;
    const all = await tasks.snapshot();
    // The press before this one sent it, and its answer was lost.
    if (all.chatMessages.some(({ id }) => id === message)) return true;
    const lead = await bots.get('leads', question.taskId);
    if (lead?.state !== 'LEADS' || lead.botId !== bot.id) return false;
    // The step that the end of the app cut comes next then: a turn, a review, or what waited to go out.
    const { crashed } = question.about ?? {};
    if (crashed) return bots.changeLead(lead.taskId, (current) => ({ ...current, letOn: crashed })).then(() => true);
    const [permission] = await bots.list('permissions', { bot_id: bot.id, state: 'GIVEN' });
    const reading = readLead(all, lead, bot, permission, this.host.now().toISOString());
    if (!reading || standsAt(reading) !== question.askedOn) return false;
    if (step.do === 'GIVE') return await this.agents.choosePersonally(lead.taskId, { id: message, use: step.use, words: step.handover }) === undefined;
    // An agent that waits for an answer reads no message before it has one.
    const waits = openQuestionOf(all, lead.taskId);
    if (waits) return step.do === 'WRITE' && await this.answersAgent(waits, [step.message, chosen]);
    await this.work.write(bot, lead, { id: message, text: step.do === 'WRITE' ? step.message : 'Continue', asked: [], told: 0 });
    return true;
  }

  /** Gives the agent the first of these words that its question takes. What only the person has, and what fits none of its answers, is for the bot. */
  private async answersAgent(request: InteractionRequestRecord, words: readonly string[]): Promise<boolean> {
    const { questions } = request.request as AgentUserInputRequest;
    if (questions.some(({ isSecret }) => isSecret)) return false;
    for (const answer of words) {
      let answers: string[];
      try {
        answers = answersTo(questions, answer);
      } catch (error) {
        if (error instanceof Refusal) continue;
        throw error;
      }
      await answerAgent(this.host, request, answers);
      return true;
    }
    return false;
  }

  private async putOff(id: string, until: string): Promise<void> {
    const { bots } = this.host.stores;
    const question = await bots.get('questions', id);
    if (question?.state !== 'OPEN') throw new UserFacingError('This question is not open any more.');
    await bots.save('questions', { ...question, laterUntil: until, updatedAt: this.host.now().toISOString() });
    this.host.changed({ botId: question.botId, what: 'QUESTION' });
  }
}
