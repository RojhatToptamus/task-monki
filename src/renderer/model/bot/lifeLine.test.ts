import { expect, it } from 'vitest';
import type { BotLogEntry, BotQuestion } from '../../../shared/bot';
import { makeLead, minutes } from '../../../testSupport/botRecords';
import { lifeLine } from './lifeLine';

const row = (kind: BotLogEntry['kind'], at: number, note: string): BotLogEntry => ({ seq: at + 1_000, botId: 'bot-1', kind, at: minutes(at), taskId: 'task-1', words: 'Export orders as CSV', note });
const asked: BotQuestion = {
  id: 'question-1', botId: 'bot-1', taskId: 'task-1', waits: [], kind: 'QUESTION', words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], state: 'ANSWERED',
  answer: { index: 0, at: minutes(-140) }, createdAt: minutes(-180), updatedAt: minutes(-140)
};
const cause = { check: 'test', words: 'A shop name with a comma breaks the row', at: minutes(-20), from: 'TEST_NAME' as const };
const life = [row('STARTED', -221, 'Started'), row('HANDED_OVER', -150, 'Claude took over from Codex. Codex failed twice in the same way'), row('REVIEWED', -60, 'Reviewed by Claude. Nothing open'), row('MERGED', 0, 'Merged. 6 of 6 checks passed')];

it('tells the whole way of a task: each question, change of agent, review and red check, and how long it took', () => {
  const line = lifeLine({ log: life, questions: [asked], lead: makeLead({ state: 'ENDED', repairs: 1, cause }) })!;
  expect(line.words).toBe('Started, asked you once, Claude took over from Codex, reviewed, fixed a red check, merged in 3 h 41 min');
  expect(line.steps.map(({ words }) => words)).toEqual([
    'Started with Codex', 'Asked you: How should refunds show up?', 'Claude took over from Codex', 'Reviewed by Claude', 'Codex fixed a red check', 'Merged'
  ]);
  expect(line.steps[1]!.note).toMatch(/^You chose “As negative amounts” at /u);
});

it('claims nothing that is not there: a check that is still red, a question taken back, or a life without a row', () => {
  const open = makeLead({ repairs: 1, cause });
  expect(lifeLine({ log: life.slice(0, 1), questions: [{ ...asked, state: 'WITHDRAWN' }], lead: open })!.words).toBe('Started');
  expect(lifeLine({ log: [], questions: [], lead: open })).toBeUndefined();
});
