import { describe, expect, it } from 'vitest';
import type { BotRef, BotStep } from './bot';
import { doingWords, turnLine } from './turnLine';

const TITLES: Record<string, string> = { export: 'Export orders as CSV', form: 'Address form', mail: 'Email the export', monthly: 'Monthly export', page: 'Faster landing page', storefront: 'storefront', website: 'website' };
const nameOf = (ref: BotRef) => (ref.kind === 'PULL_REQUEST' ? `pull request ${ref.number}` : TITLES[ref.id]);
const codex = { agent: 'codex', model: 'gpt-6.3' } as BotStep['agent'];
const step = (act: BotStep['act'], ids: string[], more: Partial<BotStep> = {}): BotStep => ({
  at: '2026-12-28T19:00:00.000Z', act, state: 'DONE', about: ids.map((id) => ({ kind: ['storefront', 'website'].includes(id) ? 'PROJECT' as const : 'TASK' as const, id })), ...more
});
const read = [step('READ', ['storefront']), step('READ', ['website'])];
const started = ['export', 'form', 'page'].map((id) => step('STARTED', [id]));
const planned = ['mail', 'monthly'].map((id) => step('PLANNED', [id]));
const wrote = step('WROTE', ['form'], { agent: codex });

describe('the line of a bot\'s turn', () => {
  it('grows by kinds in the order in which they began, with what runs now behind them', () => {
    const steps = [...read, ...started, ...planned, { ...wrote, state: 'RUNS' as const }];
    expect(turnLine(steps, nameOf, true)).toEqual({ past: 'Read storefront and website, started 3 tasks, planned 2', now: 'writing to Codex in Address form' });
    expect(turnLine([], nameOf, true)).toEqual({ past: '' });
    // In the list and at the field it stands alone.
    expect([doingWords(steps, nameOf), doingWords(read, nameOf)]).toEqual(['Writing to Codex in Address form', 'Thinking']);
  });

  it('tells first what changed something, once it is over, and folds what is more than four kinds', () => {
    expect(turnLine([...read, ...started, wrote], nameOf).past).toBe('Started 3 tasks, wrote to Codex in Address form, read storefront and website');
    const many = [...read, ...started, wrote, step('STOPPED', ['mail']), step('ASKED_REVIEW', ['page']), step('PROMISED', []), step('PROMISED', [])];
    expect(turnLine(many, nameOf).past).toBe('Started 3 tasks, wrote to Codex in Address form, stopped Email the export, and 3 more');
  });

  it('names the one task of a turn once, and says "it" after that', () => {
    const turn = [step('READ', ['form']), step('MADE_READY', ['form'])];
    expect(turnLine(turn, nameOf).past).toBe('Handed in Address form, read its change');
    expect(turnLine([turn[0]!, { ...turn[1]!, state: 'RUNS' }], nameOf, true)).toEqual({ past: 'Read the change in Address form', now: 'handing it in' });
    expect(turnLine([...turn, step('READ', ['export'])], nameOf).past).toBe('Handed in Address form, read the change in Address form and the change in Export orders as CSV');
  });

  it('claims nothing that failed, and names what was meant to change something', () => {
    const failed = { ...wrote, state: 'FAILED' as const };
    expect(turnLine([...read, failed, { ...step('READ', ['export']), state: 'FAILED' }], nameOf).past).toBe('Read storefront and website, couldn’t write to Codex in Address form');
    // Where nothing else happened, the line says what did not.
    expect(turnLine([{ ...step('LOOKED_AT_PAGE', ['page'], { path: '/start/' }), state: 'FAILED' }], nameOf).past).toBe('Couldn’t look at /start/');
    // While it works nothing says so yet: it can still try again.
    expect(turnLine([failed], nameOf, true)).toEqual({ past: '' });
  });

  it('shows no word of a tool or of the model, and counts what has no name', () => {
    const steps = [step('READ', ['storefront'], { path: 'src/export.ts', note: 'read_file' }), step('READ', ['storefront'], { path: 'src/mail.ts' }), step('GAVE', ['mail'], { agent: { agent: 'claude-agent-acp', model: 'sonnet-5.6' } as BotStep['agent'] }), step('STARTED', ['gone'])];
    expect(turnLine(steps, nameOf).past).toBe('Gave Email the export to Sonnet, started a task, read export.ts and mail.ts');
    expect(turnLine([step('LOOKED_AT_PICTURE', []), step('LOOKED_AT_PAGE', ['page'], { path: '/receipt' })], nameOf).past).toBe('Looked at your picture, looked at /receipt');
    expect(turnLine([step('LOOKED_AT_PAGE', ['storefront'], { path: '/' })], nameOf).past).toBe('Looked at the start page');
  });
});
