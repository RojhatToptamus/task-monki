import { describe, expect, it } from 'vitest';
import { BOT_TEMPLATES, freeCharacter, nameFrom, nextLook, templateRecords } from './botTemplates';

const given = { repositoryIds: ['storefront', 'website'], standard: { agent: 'codex', model: 'gpt-6.3', effort: 'low' }, now: new Date('2026-12-30T10:00:00') };
const recordsOf = (id: string, choices = {}) => templateRecords(BOT_TEMPLATES.find((template) => template.id === id)!, choices, given);

describe('a template', () => {
  it('has a purpose that a bot can take as it stands, and a look of its own that is not the main bot’s', () => {
    for (const { purpose, name } of BOT_TEMPLATES) {
      expect(purpose.length).toBeLessThanOrEqual(1_000);
      expect(name.length).toBeLessThanOrEqual(24);
    }
    expect(new Set(BOT_TEMPLATES.map(({ character }) => character)).size).toBe(BOT_TEMPLATES.length);
  });

  it('holds by its records what its text promises never to do', () => {
    // "Never start work on code": it can lead nothing, and what it starts reads alone.
    expect(recordsOf('product').bot).toEqual({ starts: 'READS', openAtMost: 0 });
    for (const id of ['reviewer', 'triage']) expect(recordsOf(id).bot.starts).toBe('READS');
    expect(recordsOf('factory').bot).toEqual({ starts: 'ANY', openAtMost: 3 });
    expect(recordsOf('factory', { openAtMost: 1 }).bot.openAtMost).toBe(1);
  });

  it('watches each project that it reads from a Git host, from now on', () => {
    expect(recordsOf('triage').promises.map(({ watch }) => watch)).toEqual(['storefront', 'website'].map((repositoryId) => ({ repositoryId, kind: 'ISSUES', since: given.now.toISOString() })));
    expect(recordsOf('factory').promises).toMatchObject([{ every: 'WORKDAY' }]);
  });

  it('reviews at its own effort with the person’s agent, and leaves the model to it', () => {
    expect(recordsOf('reviewer').rules).toEqual([{ kind: 'Reviews', use: { agent: 'codex', effort: 'high' } }]);
    // What the person chose for all reviews stays their choice.
    expect(templateRecords(BOT_TEMPLATES.find(({ id }) => id === 'reviewer')!, {}, { ...given, reviews: { agent: 'claude-agent-acp', model: 'sonnet', effort: 'low' } }).rules).toEqual([{ kind: 'Reviews', use: { agent: 'claude-agent-acp', model: 'sonnet', effort: 'high' } }]);
  });
});

it('finds the next time of a rhythm, and never one that has passed', () => {
  const day = (every: 'DAY' | 'WORKDAY' | 'WEEK', now: string) => nextLook(every, 8, new Date(now)).toDateString();
  expect(day('DAY', '2026-12-30T07:00:00')).toBe('Wed Dec 30 2026');
  expect(day('DAY', '2026-12-30T08:00:00')).toBe('Thu Dec 31 2026');
  // From a Friday morning on, the next workday is Monday.
  expect(day('WORKDAY', '2027-01-01T09:00:00')).toBe('Mon Jan 04 2027');
  expect(day('WEEK', '2026-12-30T07:00:00')).toBe('Mon Jan 04 2027');
});

it('names a bot after what the person wants of it, and never twice the same', () => {
  expect(nameFrom('Read new issues every morning and look at the tests.', [])).toBe('Issues');
  expect(nameFrom('Read new issues every morning.', ['issues'])).toBe('Issues 2');
  expect(nameFrom('Watch the weather.', [])).toBe('Helper');
  expect(freeCharacter(['main', 'product'])).toBe('factory');
});
