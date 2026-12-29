import type { AskedStep, BotAct, BotQuestion } from '../../shared/bot';
import { stepAnswer } from '../../shared/botSteps';
import { UserFacingError } from '../../shared/userFacingError';
import type { BotHost } from './BotHost';

/** What the press does for each act at once. */
export type StepPresses = Partial<Record<BotAct, (step: AskedStep) => Promise<void>>>;

/** The cards that ask the person for one step. Their press is the only way to a lasting right, which never holds merging. */
export class BotSteps {
  constructor(private readonly host: BotHost, private readonly does: StepPresses) {}

  /** One press on a card. The same press a second time changes nothing. */
  async press(question: BotQuestion, index: number | undefined): Promise<void> {
    const { bots } = this.host.stores;
    if (question.state === 'ANSWERED') {
      if (question.answer?.index === index) return;
      throw new UserFacingError('You answered this already.');
    }
    const answer = index === undefined ? undefined : stepAnswer(question, index);
    const step = question.about?.step;
    if (!answer || !step) throw new UserFacingError('Choose one of the answers.');
    const does = async () => { if (answer !== 'NOT_NOW') await this.does[step.act]?.(step); };
    // The command on the card gets the person's yes before the app answers in their place, which would refuse a new one.
    if (step.act === 'APPROVE') await does();
    if (answer === 'ALWAYS') await allowAlways(this.host, question.botId, step.act);
    if (step.act !== 'APPROVE') await does();
    const at = this.host.now().toISOString();
    await bots.save('questions', { ...question, state: 'ANSWERED', answer: { index: index!, at }, updatedAt: at });
    // Who waits for the right hears of it here.
    this.host.changed({ botId: question.botId, what: 'QUESTION' });
  }
}

/** The lasting right that a press on "always" gives. */
export async function allowAlways({ stores }: Pick<BotHost, 'stores'>, botId: string, act: BotAct): Promise<void> {
  if (act === 'MERGE') throw new UserFacingError('Merging always asks, or ends at a time.');
  await stores.bots.change(botId, (bot) => {
    if (bot.state !== 'ON') throw new UserFacingError(`${bot.name} is off.`);
    return act === 'APPROVE' ? { ...bot, access: 'REVIEWED' } : { ...bot, always: [...new Set([...bot.always, act])] };
  });
}
