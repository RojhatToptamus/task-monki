import { describe, expect, it } from 'vitest';
import { makeLead } from '../testSupport/botRecords';
import { LEAD_STAGES, type BotWork, type BotWorkRow, type LeadStage } from './bot';
import { runningOf, workGroup } from './botWork';

const row = (stage: LeadStage, more: Partial<BotWorkRow> = {}): BotWorkRow => ({ taskId: stage, title: stage, repositoryId: 'project-1', use: makeLead().use, stage, ...more });
const workOf = (rows: BotWorkRow[], mayPush = false): BotWork => {
  const work: BotWork = { needs: [], now: [], next: [], today: [], asked: [] };
  for (const each of rows) work[workGroup(each, mayPush)].push(each);
  return work;
};

describe('the work of a bot', () => {
  it('has a place for each stage, and the person is asked only for what they alone can settle', () => {
    const open = LEAD_STAGES.filter((stage) => stage !== 'MERGED' && stage !== 'DONE');
    const work = workOf(open.map((stage) => row(stage)));
    expect(work.needs.map(({ stage }) => stage)).toEqual(['NEEDS_APPROVAL', 'HELD', 'CAN_MERGE', 'READY']);
    expect(work.next.map(({ stage }) => stage)).toEqual(['WAITS_FOR_TASK']);
    expect(workOf([row('READY'), row('CAN_MERGE')], true)).toMatchObject({ needs: [{ stage: 'CAN_MERGE' }], now: [{ stage: 'READY' }] });
    expect(workOf([row('WORKS', { asks: 'Which date?' })]).needs).toHaveLength(1);
  });

  it('counts a drop for each agent that still works on one question', () => {
    expect(runningOf(workOf([row('WORKS', { running: true, answers: { of: 3, open: ['a', 'b'], running: 2 } }), row('WORKS', { running: true })]))).toBe(3);
  });

  it('counts a drop for each agent that works, each of several answers too, and for nothing that waits', () => {
    const works = ['WORKS', 'REVIEWS', 'STUCK'] as const;
    const rows = LEAD_STAGES.filter((stage) => stage !== 'MERGED' && stage !== 'DONE').map((stage) => row(stage, works.includes(stage as never) ? { running: true } : {}));
    expect(runningOf(workOf(rows))).toBe(3);
    expect(runningOf(workOf([...rows, ...['codex', 'claude', 'grok'].map((taskId) => row('WORKS', { taskId, running: true }))]))).toBe(6);
    // Code brings it on its way, and no agent works.
    expect(runningOf(workOf([row('WORKS')]))).toBe(0);
  });
});
