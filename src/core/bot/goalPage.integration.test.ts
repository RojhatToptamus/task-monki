import { afterEach, describe, expect, it, vi } from 'vitest';
import { goalPoints, goalState } from '../../shared/goalPoints';
import { openGoalShop } from '../../testSupport/goalShop';
import { hasBrowser } from '../../testSupport/pinnedBrowser';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
}, 60_000);
const HOUR = 60 * 60_000;

describe.skipIf(!hasBrowser)('a goal that measures a real page', () => {
  it('goes from the press to the point on its line that names the task, with the page as the Git host has it', async () => {
    const s = await openGoalShop(cleanups);
    const { operations, goals } = s.service.bots!;
    const card = await s.suggest();
    await s.pass(1_000);
    expect(await s.goal()).toMatchObject({ state: 'PROPOSED', values: [] });

    await operations.answerBotQuestion!({ id: card, index: 1 });
    await s.pass(1_000);
    const [first] = (await s.goal()).values;
    expect(first).toMatchObject({ tip: await s.git(s.folder, 'rev-parse', 'main') });
    expect(first!.value).toBeGreaterThanOrEqual(1.5);
    expect(goalState(await s.goal())).toBe('ON_THE_WAY');

    // The bot suggests a task, and the person's press starts it.
    const proposal = { id: '4f3c1f0e-5a52-4b0e-9d6e-0d3a3f6f7a11', title: 'Smaller picture on the receipt', brief: 'Make the picture smaller. [agent-test:complete]' };
    await goals.result(await s.goal(), { state: 'MISSING', line: 'The picture is far too large', from: 'BOT' }, proposal);
    await operations.answerBotProposal!({ goalId: s.goalId, proposalId: proposal.id, start: true });
    const taskId = (await s.persistence.bots.list('leads', { goal_id: s.goalId }))[0]!.taskId;
    await vi.waitFor(async () => expect((await s.service.getTaskDetail(taskId)).task.workflowPhase).toBe('REVIEW'), { timeout: 30_000, interval: 50 });
    const head = await s.merge(taskId);

    // No branch of the person moved, and the number is of the new code all the same.
    await s.pass(2 * HOUR);
    const { values } = await s.goal();
    expect(await s.git(s.folder, 'rev-parse', 'main')).toBe(first!.tip);
    expect(values).toHaveLength(2);
    expect(values[1]).toMatchObject({ tip: head, by: [taskId] });
    expect(values[1]!.value).toBeLessThan(1);
    expect(goalPoints(values).map(({ taskIds }) => taskIds)).toEqual([[taskId]]);
    expect(goalState(await s.goal())).toBe('REACHED');
  }, 120_000);
});

it.runIf(!hasBrowser)('needs the pinned browser in .local/programs', ({ skip }) => skip());
