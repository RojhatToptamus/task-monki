import type { BotAct, BotQuestion } from './bot';

/** What the app asks for one step at a time. Merging has a dialog of its own. */
export type AskedAct = Exclude<BotAct, 'MERGE'>;

const CARDS: Record<AskedAct, { always: string; once: string; covers: string }> = {
  APPROVE: { always: 'Always approve', once: 'Approve', covers: 'Always approve covers what you’ve approved before and what a second agent lets through. Change it any time in Settings.' },
  PREVIEW: { always: 'Always start it', once: 'Start', covers: 'Always start it covers every preview that you approved once. Change it any time in Settings.' },
  PUSH: { always: 'Always push', once: 'Push', covers: 'Always push covers all your projects. Change it any time in Settings.' }
};

/** The answers of a card that asks for a step, and what "always" covers. */
export function stepAnswers(act: AskedAct): Pick<BotQuestion, 'answers' | 'lines'> {
  const { always, once, covers } = CARDS[act];
  return { answers: ['Not now', always, once], lines: covers };
}

/** Without a Git host there is nothing to push: the work ends as a commit on its branch. */
export const KEEP_ANSWERS: Pick<BotQuestion, 'answers' | 'lines'> = { answers: ['Not now', 'Keep it'], lines: 'It goes into a commit on its branch, and the task is done.' };

/** What a press on an answer of such a card gives. A card without "always" has two answers. */
export function stepAnswer({ answers }: Pick<BotQuestion, 'answers'>, index: number): 'NOT_NOW' | 'ALWAYS' | 'ONCE' | undefined {
  if (answers[index] === undefined) return undefined;
  if (index === 0) return 'NOT_NOW';
  return index === answers.length - 1 ? 'ONCE' : 'ALWAYS';
}

/** As somebody would say it, because it stands in the chat as the person's own words. Whole sentences come after what they replace. */
export function insteadOf(decided: string, wanted: string): string {
  const [was, now] = [decided, wanted].map((words) => words.trim().replace(/\.$/u, '')) as [string, string];
  return /[.!?:\n]/u.test(now) ? `Instead of “${was}”: ${wanted}` : `${now} instead of “${was}”.`;
}
