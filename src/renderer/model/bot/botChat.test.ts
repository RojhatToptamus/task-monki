import type { BotLogEntry } from '../../../shared/bot';
import type { RunRecord } from '../../../shared/contracts';
import { expect, it } from 'vitest';
import { makeLead, minutes } from '../../../testSupport/botRecords';
import { askedNow, browserCard, evidenceLine, lapsedLine, leadingAnswer, listsFrom, neverLine, redCheck, readyUnder, refusedCommand, sinceThen, writerOf } from './botChat';

const morning = { startedAt: minutes(0), endedAt: minutes(1) };

it('lists all that happened since the person left under what the bot tells them later, and else only what no words told', () => {
  expect(listsFrom(morning, { wakes: true, left: minutes(-9 * 60) })).toBe(minutes(-9 * 60));
  // An hour is no absence, and an answer to the person is no report.
  expect(listsFrom(morning, { wakes: true, left: minutes(-60) })).toBe(morning.endedAt);
  expect(listsFrom(morning, { wakes: false, left: minutes(-9 * 60) })).toBe(morning.endedAt);
  expect(listsFrom(undefined, { wakes: false, left: undefined })).toBeUndefined();
});

it('offers a refused command while its task is open and the person did not allow it, and tells it as past after that', () => {
  const refused = (seq: number, taskId: string, more: Partial<BotLogEntry> = {}): BotLogEntry => ({ seq, botId: 'bot-1', at: minutes(seq), kind: 'REFUSED', taskId, words: 'Refused `npm publish`', ...more });
  const { change, rest } = sinceThen([refused(4, 'open'), refused(3, 'open'), refused(2, 'merged'), refused(1, 'open', { changed: { to: 'Allowed', at: minutes(2) } })], minutes(0), new Set(['open']));
  expect([change.map(({ seq }) => seq), rest.map(({ seq }) => seq)]).toEqual([[4], [1, 2, 3]]);
});

it('tells the person nothing that they did themself', () => {
  const gave: BotLogEntry = { seq: 1, botId: 'bot-1', at: minutes(1), kind: 'HANDED_OVER', taskId: 'csv', words: 'Export orders', note: 'Sonnet took over from Codex. You chose it', own: true };
  expect(sinceThen([{ ...gave, seq: 2, own: undefined }, gave], minutes(0), new Set()).rest.map(({ seq }) => seq)).toEqual([2]);
});

it('names who changed the files, whoever has the task since', () => {
  const run = (runtimeId: string, minute: number, files: number, more = {}) => ({ chatId: 'csv', mode: 'FOLLOW_UP' as const, runtimeId, startedAt: minutes(minute), requestedSettings: { model: `${runtimeId}-model` } as RunRecord['requestedSettings'], changes: { files } as RunRecord['changes'], ...more });
  expect(writerOf([run('grok-acp', 3, 0), run('codex', 2, 2), run('claude-agent-acp', 1, 1), run('opencode', 4, 5, { chatId: 'other' })], 'csv')).toEqual({ agent: 'codex', model: 'codex-model' });
  expect(writerOf([run('grok-acp', 3, 0)], 'csv')).toBeUndefined();
});

it('says why a check is red, or which one it is, and nothing of it twice', () => {
  const cause = { check: 'test', words: 'quotes a comma', from: 'TEST_NAME' as const };
  const one = { passed: 0, failed: 1, waiting: 0 };
  expect(redCheck({ checks: one, cause, fixes: 'Codex' })).toEqual({ title: 'quotes a comma', line: 'The check “test” failed. Codex is fixing it.' });
  expect(redCheck({ checks: one, cause: { ...cause, words: 'test', from: 'CHECK_NAME' }, fixes: undefined })).toEqual({ title: 'The check “test” failed', line: 'Its log does not say why.' });
  expect(redCheck({ checks: { ...one, passed: 5 }, cause, fixes: undefined }).line).toBe('1 of 6 checks failed, test.');
});

it('puts the card of several changes where the last of them became ready', () => {
  const runs = [1, 5, 9].map((minute) => ({ id: `run-${minute}`, startedAt: minutes(minute) }));
  expect(readyUnder([{ readyAt: minutes(2) }, { readyAt: minutes(6) }], runs)).toBe('run-5');
  // Its turn is no longer on the page.
  expect(readyUnder([{ readyAt: minutes(0) }], runs)).toBe('run-1');
  for (const rows of [[], [{ readyAt: minutes(2) }, {}]]) expect(readyUnder(rows, runs)).toBeUndefined();
});

it('says why a right ended while nobody was there, what went out until then, and what waits', () => {
  const slept = { endedAt: new Date(Date.now() - 60 * 60_000).toISOString(), because: 'SLEPT' as const, merged: 3, opened: 1, pushed: 2 };
  expect(lapsedLine(slept, ['Landing page'])).toMatch(/^The computer slept at \d.+, so the permission ended there\. Until then: 3 merged, 1 pull request opened, pushed 2 more times\. Landing page waits for you\.$/u);
  expect(lapsedLine({ ...slept, because: 'APP_CLOSED', merged: 0, opened: 0, pushed: 0 }, [])).toMatch(/^Task Monki was closed at .+, so the permission ended there\. Nothing was pushed or merged until then\.$/u);
});

it('says of what no right covers only what the app holds', () => {
  expect(neverLine({ acts: ['PUSH', 'MERGE'] })).toBe('No releases, tags or deleted branches from me.');
  expect(neverLine({ acts: ['APPROVE'] })).toMatch(/A second agent decides for itself\.$/u);
});

it('says that nothing is open only of a change that somebody reviewed', () => {
  const wrote = makeLead().use;
  expect(evidenceLine({ wrote, reviewer: { agent: 'claude-agent-acp', model: 'opus-5.6' }, open: 0 })).toMatch(/Opus reviewed it, nothing is open\.$/u);
  expect(evidenceLine({ wrote: { ...wrote, agent: 'some-agent' }, open: 0 })).toBe('The agent wrote it, nobody reviewed it.');
});

it('leads with what the bot suggests, and on the card of a step or a goal with the yes, which stands last', () => {
  expect(leadingAnswer({ kind: 'QUESTION', answers: ['A', 'B'], proposal: 1 })).toBe(1);
  expect(leadingAnswer({ kind: 'QUESTION', answers: ['Yes, both', 'Leave them'] })).toBe(0);
  expect(leadingAnswer({ kind: 'GOAL', answers: ['Not now', 'Start'] })).toBe(1);
  expect(leadingAnswer({ kind: 'STEP', answers: ['Not now', 'Keep it'] })).toBe(1);
});

it('finds the whole refused command in its row, with whatever signs it has', () => {
  expect(['Refused `npm publish`', 'Refused `echo `date` > now.txt`', 'Refused `a\nb`', 'Merged'].map((words) => refusedCommand({ words }))).toEqual(['npm publish', 'echo `date` > now.txt', 'a\nb', undefined]);
});

it('keeps the card of the browser from the press until the bot can look, says why it failed, and lets a new question go first', () => {
  const card = { words: 'Download the browser?', lines: 'I need it.' };
  const [size, answer] = [{ bytes: 212_000_000, diskBytes: 629_000_000 }, { index: 1, at: minutes(0) }];
  expect(browserCard(card, size)).toEqual({ title: card.words, note: card.lines });
  expect(browserCard({ ...card, answer }, size).percent).toBe(0);
  // Designs can have started it.
  expect(browserCard(card, { ...size, percent: 43 }).title).toBe('Downloading the browser, 43%');
  expect(browserCard({ ...card, answer }, undefined).percent).toBe(100);
  expect(browserCard(card, { ...size, error: 'DISK_FULL' })).toEqual({ title: card.words, note: 'The browser needs 629 MB of free space.', failed: true });

  const question = { ...card, botId: 'bot-1', waits: [], answers: ['Not now', 'Download'], state: 'OPEN' as const, createdAt: minutes(0), updatedAt: minutes(0) };
  const [browser, other] = [{ ...question, id: 'browser', kind: 'BROWSER' as const, answer }, { ...question, id: 'other', kind: 'QUESTION' as const }];
  expect(askedNow({ questions: [browser, other] }, Date.now()).question?.id).toBe('other');
  // What the person's own words brought up comes before what waited already, and nothing that a later turn asks.
  const [wanted, later] = [{ ...other, id: 'wanted', createdAt: minutes(11) }, { ...other, id: 'later', createdAt: minutes(20) }];
  const answering = { from: minutes(10), to: minutes(12) };
  expect(askedNow({ questions: [other, wanted, later] }, Date.now(), new Set(), answering).question?.id).toBe('wanted');
  expect(askedNow({ questions: [other, later] }, Date.now(), new Set(), answering).question?.id).toBe('other');
});
