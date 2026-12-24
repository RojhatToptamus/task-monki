import { describe, expect, it } from 'vitest';
import { gitHostRefusalWords, teamGitHost } from '../../shared/gitHost';
import { archiveHeld, attentionStatus, commandRejection, firstTurnChoice, refusalStep, teamDriving } from './teamDriving';

const acme = { organizationId: 'org_acme', canDrive: true, repositoryRead: true };

describe('driving a shared task', () => {
  it('lets an eligible member take the wheel, and only its holder drive', () => {
    const task = { organizationId: 'org_acme', driver: { personId: 'usr_dana' } };
    expect(teamDriving('usr_dana', [acme], task)).toEqual({ eligible: true, driving: true, canTakeWheel: false, revoked: false });
    expect(teamDriving('usr_ali', [acme], task)).toEqual({ eligible: true, driving: false, canTakeWheel: true, revoked: false });
    expect(teamDriving('usr_ali', [acme], { ...task, driver: null })).toMatchObject({ driving: false, canTakeWheel: true });
    // Previews only, or a membership in another team, drives nothing.
    expect(teamDriving('usr_sam', [{ ...acme, canDrive: false }], task)).toEqual({ eligible: false, driving: false, canTakeWheel: false, revoked: false });
    // The holder whose right was removed drives nothing, and is told so.
    expect(teamDriving('usr_dana', [{ ...acme, canDrive: false }], task)).toEqual({ eligible: false, driving: false, canTakeWheel: false, revoked: true });
    expect(teamDriving('usr_dana', [{ ...acme, repositoryRead: false }], task).driving).toBe(false);
  });

  it('names the agent\'s waiting request as the task\'s state while it waits', () => {
    expect(attentionStatus(null)).toBeUndefined();
    expect(attentionStatus('NEEDS_APPROVAL')).toEqual({ label: 'Needs approval', tone: 'action' });
    expect(attentionStatus('NEEDS_INPUT')?.label).toBe('Needs input');
  });

  it('holds archiving whenever the runner would refuse it, and names the state the page shows', () => {
    const online = { host: { name: 'linux-runner', state: 'ONLINE' as const, offline: null, lastSeenAt: null }, attention: null };
    const idle = { agentRun: 'IDLE' as const, requestedAction: 'NONE' as const };
    expect(archiveHeld(online, idle)).toBeUndefined();
    expect(archiveHeld(online, { ...idle, agentRun: 'COMPLETED' })).toBeUndefined();
    expect(archiveHeld({ ...online, host: { ...online.host, state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: '2026-11-23T19:44:29.000Z' } }, idle))
      .toBe('linux-runner is stopped');
    // The projection keeps the run RUNNING while it waits; the page's word is the attention's.
    expect(archiveHeld({ ...online, attention: 'NEEDS_APPROVAL' }, { ...idle, agentRun: 'RUNNING' })).toBe('Answer the agent first');
    expect(archiveHeld(online, { ...idle, agentRun: 'RECOVERY_REQUIRED' })).toBe('Recovery required');
    expect(archiveHeld(online, { ...idle, agentRun: 'RUNNING' })).toBe('The agent is working');
    expect(archiveHeld(online, { ...idle, requestedAction: 'CANCEL_REQUESTED' })).toBe('The agent is working');
  });

  it('says why the runner did not apply a command, by its reason and operation', () => {
    expect(commandRejection('STALE_LEASE')).toBe('The wheel moved before this reached the runner; nothing was done.');
    expect(commandRejection('CONFLICT', 'continueRun')).toBe('The task moved on before this reached it; nothing was done.');
    // A delivery may have committed or pushed before it failed: it never reads as nothing done.
    expect(commandRejection('CONFLICT', 'createPullRequest')).toBe('The runner could not deliver the task.');
    // A merge refused for a head that moved says so, not that nothing was done.
    expect(commandRejection('CONFLICT', 'mergePullRequest')).toContain('changed since you read it');
    // An approval the runner refused may be for a run that names a secret it does not bind: never "the task moved on".
    expect(commandRejection('CONFLICT', 'approveApplicationPreview')).not.toBe(commandRejection('CONFLICT', 'continueRun'));
    // A Stop moves the turn to Stopping before the provider answers,
    // so its refusal never reads as nothing done, and one sent while the turn starts says to wait.
    expect(commandRejection('CONFLICT', 'cancelRun')).not.toContain('nothing was done');
    expect(commandRejection('BUSY', 'cancelRun')).toContain('still starting');
    // A choice is refused only on the first turn; a later turn is refused for the model it already runs on.
    expect(commandRejection('MODEL_NOT_ALLOWED', 'startRun')).toContain('Choose another');
    expect(commandRejection('MODEL_NOT_ALLOWED', 'continueRun')).toBe('The model this task runs on is not available to you here now.');
    // A command that reached its runner before it went away may have been done; one the hub kept never was.
    expect(commandRejection('UNANSWERED', 'mergePullRequest')).toBe('The runner did not say in time whether this was done. Refresh to see.');
    expect(commandRejection('EXPIRED', 'continueRun')).toBe('The runner stayed offline, so this was never delivered.');
    // A GitHub step's refusal reads in the words the hub gives a read's, by its cause, never the operation's.
    expect(commandRejection('GIT_HOST_LINK_REQUIRED', 'createPullRequest', 'EXPIRED')).toBe(gitHostRefusalWords({ code: 'GIT_HOST_LINK_REQUIRED', condition: 'EXPIRED' }, teamGitHost('GITHUB')));
    expect(commandRejection('GIT_HOST_ACCESS_DENIED', 'mergePullRequest', 'NO_PUSH')).toBe(gitHostRefusalWords({ code: 'GIT_HOST_ACCESS_DENIED', condition: 'NO_PUSH' }, teamGitHost('GITHUB')));
    expect(commandRejection('GIT_HOST_ACCESS_DENIED', 'refreshGitHub')).toBe(gitHostRefusalWords({ code: 'GIT_HOST_ACCESS_DENIED' }, teamGitHost('GITHUB')));
    // A link the step needs offers to reconnect where it failed; nothing else does.
    expect(refusalStep('GIT_HOST_LINK_REQUIRED')).toBe('RECONNECT_GITHUB');
    expect(refusalStep('GIT_HOST_ACCESS_DENIED')).toBeUndefined();
    // A person's own files, drafts, questions and runner steps never read as the task having moved on.
    const movedOn = commandRejection('CONFLICT', 'continueRun');
    for (const op of ['stageTaskAttachmentBatch', 'discardTaskAttachmentDraft', 'saveTaskAgentDraft', 'saveTaskReviewDraft', 'saveTaskPrompt',
      'askSideQuestion', 'stopSideQuestion', 'endSideThread', 'retryRun', 'prepareWorktree', 'updateWorktreeComparison',
      'updateAgentNativeSession']) {
      expect(commandRejection('CONFLICT', op), op).not.toBe(movedOn);
    }
    // A share used up says whose and of what: a question's hour, or the runner's staging room.
    expect(commandRejection('LIMIT_REACHED', 'askSideQuestion')).toContain('limit on questions');
    expect(commandRejection('LIMIT_REACHED', 'stageTaskAttachmentBatch')).toContain('other tasks');
    expect(commandRejection('BUSY', 'askSideQuestion')).toContain('already running');
    // The hub's own words stand for what is no rejection, such as an offline runner.
    expect(commandRejection('HOST_OFFLINE', 'cancelRun')).toBeUndefined();
  });
});

describe('a first turn\'s model choice on a runner', () => {
  it('names its runtime only where it is not the runner\'s task runtime, and sends nothing without a model', () => {
    expect(firstTurnChoice({ runtimeId: 'claude-agent-acp', model: 'sonnet', reasoningEffort: 'low' }, 'claude-agent-acp'))
      .toEqual({ model: 'sonnet', reasoningEffort: 'low' });
    expect(firstTurnChoice({ runtimeId: 'codex', model: 'gpt-5' }, 'claude-agent-acp')).toEqual({ model: 'gpt-5', runtimeId: 'codex' });
    // Untouched, the runner's default runs: no choice at all.
    expect(firstTurnChoice({ runtimeId: 'codex' }, 'claude-agent-acp')).toBeUndefined();
    expect(firstTurnChoice(undefined, 'claude-agent-acp')).toBeUndefined();
  });
});
