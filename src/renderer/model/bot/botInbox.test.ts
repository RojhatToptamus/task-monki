import { describe, expect, it } from 'vitest';
import type { BotPage, BotQuestion } from '../../../shared/bot';
import { makeBotReading, makeWorkRow, minutes, NOW } from '../../../testSupport/botRecords';
import { botNotices, botWaits, firstSentence, quietTasks, type BotDesk } from './botInbox';

const question = (more: Partial<BotQuestion> = {}): BotQuestion => ({
  id: 'q', botId: 'bot-1', taskId: 'range', waits: ['range'], kind: 'QUESTION', words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], proposal: 0, state: 'OPEN', createdAt: NOW, updatedAt: NOW, ...more
});
const desk = (work: Parameters<typeof makeBotReading>[0] & object, page: Partial<BotPage> = {}): BotDesk => {
  const reading = makeBotReading({ ...work, page });
  return { bots: [reading.summary], pages: [reading.page] };
};
const names = { project: () => 'storefront' };
const nobodyLooks = () => false;

describe('what waits for the person at a bot', () => {
  const work = {
    needs: [makeWorkRow('range', 'Date range', { stage: 'ASKS', asks: 'How should refunds show up?' }), makeWorkRow('page', 'Landing page', { stage: 'CAN_MERGE', running: undefined }), makeWorkRow('form', 'Address form', { stage: 'NEEDS_APPROVAL', asks: 'npm install' })],
    now: [makeWorkRow('csv', 'Export orders')]
  };

  it('has one row for each thing, and its tasks have none beside it but an approval, which only the person can give', () => {
    const now = desk({ work }, { questions: [question()] });
    const waits = botWaits(now, names, Date.parse(NOW));
    expect(waits.map(({ words, note }) => [words, note])).toEqual([
      ['How should refunds show up?', 'Date range, storefront. Monki suggests “As negative amounts”'], ['Merge “Landing page”?', 'storefront']
    ]);
    expect([...quietTasks(now, waits)].sort()).toEqual(['csv', 'page', 'range']);
  });

  it('is gone while the person put it off', () => {
    const later = desk({ work: { needs: [] } }, { questions: [question({ laterUntil: minutes(30) })] });
    expect(botWaits(later, names, Date.parse(NOW))).toEqual([]);
    expect(botWaits(later, names, Date.parse(minutes(31)))).toHaveLength(1);
  });
});

describe('the notices of the system', () => {
  const before = desk({});

  it('tell a new question once under the name of the bot, and an approval that waits for the person', () => {
    const approval = makeWorkRow('form', 'Address form', { stage: 'NEEDS_APPROVAL', asks: 'npm install\n--save' });
    const after = desk({ work: { needs: [approval], now: [makeWorkRow('csv', 'Export orders')] } }, { questions: [question()] });
    expect(botNotices(before, after, nobodyLooks)).toEqual([
      { taskId: 'form', title: 'Monki', body: 'Codex wants to run npm install' }, { taskId: 'talk-1', title: 'Monki', body: 'How should refunds show up?' }
    ]);
    expect(botNotices(after, after, nobodyLooks)).toEqual([]);
    expect(botNotices(before, after, () => true)).toEqual([]);
  });

  it('say nothing of a result where the person wants questions alone, and nothing at all where they said so', () => {
    const told = (tells: 'QUESTIONS_AND_RESULTS' | 'QUESTIONS' | 'NOTHING') => {
      const { summary, page } = makeBotReading({ unread: true });
      return botNotices(before, { bots: [summary], pages: [{ ...page, bot: { ...page.bot, tells }, questions: tells === 'NOTHING' ? [question()] : [] }] }, nobodyLooks);
    };
    expect(told('QUESTIONS_AND_RESULTS')).toMatchObject([{ newsOf: 'bot-1' }]);
    expect(told('QUESTIONS')).toEqual([]);
    expect(told('NOTHING')).toEqual([]);
  });

  it('are one plain sentence', () => {
    expect(firstSentence('**Export orders** is merged, all 6 checks passed. The next one runs.')).toBe('Export orders is merged, all 6 checks passed.');
    expect(firstSentence('- `orders.ts` is red\n- more')).toBe('orders.ts is red');
  });
});
