import { describe, expect, it } from 'vitest';
import { clearFailedActions, dismiss, keep, keptChanges, keptFailure, keptMessages, keptNote, NO_KEPT, settle, type KeptCommands, type KeptSource } from './teamKept';

const taskId = '0c1f8a5e-7a2b-4c3d-9e8f-1a2b3c4d5e6f';
const runId = '5e6f0c1f-8a5e-4a2b-8c3d-9e8f1a2b3c4d';
const command = (op: string, input: Record<string, unknown>): KeptSource => ({ id: crypto.randomUUID(), op, input: { taskId, ...input } });

describe('commands the hub keeps for an offline runner', () => {
  it('shows kept messages in the queue, holds the rows a kept change is for, and names an action that failed', () => {
    const queue = command('queueTaskInstruction', { runId, instruction: 'Round the tax.' });
    const resume = command('continueRun', { runId });
    const edit = command('editTaskInstruction', { id: 'instruction-1', instruction: 'Round half up.', expected: 'Round down.' });
    const withdraw = command('editTaskInstruction', { id: 'instruction-2', expected: 'Log the totals.' });
    let kept = [queue, resume, edit, withdraw, queue].reduce<KeptCommands>(keep, NO_KEPT);
    expect(keptMessages(kept)).toEqual([{ id: queue.id, text: 'Round the tax.' }]);
    expect(keptChanges(kept)).toEqual({ 'instruction-1': 'Edit waits for the runner', 'instruction-2': 'Removal waits for the runner' });
    expect(keptNote(kept, 'build-01')).toBe('Continue sends when build-01 is back.');
    // A live step the runner took before it went away does not wait for it: where it was taken says so.
    expect(keptNote(keep(NO_KEPT, command('cancelRun', { runId })), 'build-01')).toBeUndefined();

    kept = settle(kept, queue.id, 'The runner stayed offline, so this was never delivered.');
    kept = settle(kept, withdraw.id, 'The wheel moved before this reached the runner; nothing was done.');
    kept = settle(settle(kept, edit.id, undefined), resume.id, undefined);
    // A message that never reached the agent keeps its words, with why.
    expect(keptMessages(kept)).toEqual([{ id: queue.id, text: 'Round the tax.', error: 'The runner stayed offline, so this was never delivered.' }]);
    expect(keptChanges(kept)).toEqual({});
    expect(keptNote(kept, 'build-01')).toBeUndefined();
    expect(keptFailure(kept)).toBe('Removing a queued message: the wheel moved before this reached the runner; nothing was done.');

    // The next command clears the failed action; the failed message stays until it is dismissed.
    kept = clearFailedActions(kept);
    expect(keptFailure(kept)).toBeUndefined();
    expect(keptMessages(kept)).toHaveLength(1);
    expect(keptMessages(dismiss(kept, queue.id))).toEqual([]);
  });
});
