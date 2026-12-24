import { describe, expect, it } from 'vitest';
import { makeRunRecord, makeTaskRecord } from '../../testSupport/rendererRecords';
import { followUpSettings } from './AgentRunSettingsPolicy';

describe('the settings of a turn after another', () => {
  // The model New task chose starts the first turn alone: a turn, a retry or a fork after it keeps
  // the model the last run ran on.
  it('keeps the model and effort the turn before ran on, over the task\'s, and takes the turn\'s own request over both', () => {
    const task = makeTaskRecord({ runtimeId: 'deterministic-acp', agentSettings: { runtimeId: 'deterministic-acp', model: 'deterministic', reasoningEffort: 'medium', approvalPolicy: 'never' } });
    const run = makeRunRecord({ runtimeId: 'deterministic-acp', requestedSettings: { runtimeId: 'deterministic-acp', model: 'deterministic-quick', reasoningEffort: 'low', approvalPolicy: 'never' } });
    expect(followUpSettings(task, run, undefined, false)).toMatchObject({ model: 'deterministic-quick', reasoningEffort: 'low', approvalPolicy: 'never' });
    expect(followUpSettings(task, run, { reasoningEffort: 'high' }, false)).toMatchObject({ model: 'deterministic-quick', reasoningEffort: 'high' });

    // A turn that named no model leaves the task's, and so does one on another runtime than the next turn's.
    const unnamed = makeRunRecord({ runtimeId: 'deterministic-acp', requestedSettings: { runtimeId: 'deterministic-acp', approvalPolicy: 'never' } });
    expect(followUpSettings(task, unnamed, undefined, false)).toMatchObject({ model: 'deterministic', reasoningEffort: 'medium' });
    expect(followUpSettings(task, run, { runtimeId: 'codex' }, false)).toMatchObject({ runtimeId: 'codex', model: 'deterministic', reasoningEffort: 'medium' });
  });
});
