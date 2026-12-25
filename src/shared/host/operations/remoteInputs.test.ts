import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HOST_OPERATIONS, isLiveCommand, isRemoteOperation, OPERATION_NAMES, type OperationSpec, type RemoteOperationName } from './index';
import { REFINEMENT_KEPT, REMOTE_WORK_UNAVAILABLE_WORDS, refinementResult, remoteWorkListingResult } from './remoteInputs';

const taskId = randomUUID();
const REMOTE_OPERATION_NAMES = OPERATION_NAMES.filter(isRemoteOperation);

describe('remote operations', () => {
  it('answers through the hub only the results the driver reads, each to its fields and bounds', () => {
    const resultOf = (op: RemoteOperationName) => (HOST_OPERATIONS[op] as unknown as OperationSpec<unknown, unknown, unknown, unknown>).remote!.result;
    // A command's result, or what a call on the host answers:
    // a person's own connections on a runner, and the team's, each to its fields, the
    // runtimes a new task there may take, and the team's usage.
    expect(REMOTE_OPERATION_NAMES.filter((op) => resultOf(op)).sort()).toEqual([
      'addConnectionKey', 'addTeamConnectionKey', 'cancelConnectionSignIn', 'disconnectConnection', 'duplicateDesign', 'forgetConnection', 'getActiveConnections', 'getAgentRuntimeCatalog', 'getConnectionCatalog', 'getDesign',
      'getSealChallenge', 'listConnections', 'listRemoteWork', 'listTeamConnections', 'mergePullRequestUpdate', 'prepareWorktree', 'readTeamUsage', 'refinePrompt',
      'removeTeamConnectionKey', 'replyToPullRequest', 'rerunPullRequestChecks', 'retryRun', 'saveDesignDraft', 'setActiveConnection', 'setMembersOwnAccounts', 'stageTaskAttachmentBatch',
      'startConnectionSignIn', 'submitConnectionCode'
    ]);
    // The team's usage carries counts by person and nothing else.
    const usage = { month: '2026-11', people: [{ personId: 'usr_dana', requests: 2, inputTokens: 10, cachedInputTokens: 4, outputTokens: 3, costMicroUsd: 120 }] };
    expect(resultOf('readTeamUsage')!(usage)).toEqual(usage);
    expect(() => resultOf('readTeamUsage')!({ ...usage, people: [{ ...usage.people[0], email: 'dana@example.invalid' }] })).toThrow('unexpected field "email"');
    // A model crosses by name alone, never with its runtime's own metadata, which may name the runner's paths.
    const model = {
      id: 'm', runtimeId: 'codex', model: 'm', displayName: 'M', hidden: false, supportedReasoningEfforts: [], serviceTiers: [], inputModalities: [], isDefault: true
    };
    const choices = { runtimes: [], models: [model], defaultRuntimeId: 'codex', refreshedAt: '2026-10-31T12:00:00.000Z' };
    expect(resultOf('getAgentRuntimeCatalog')!(choices)).toEqual(choices);
    expect(() => resultOf('getAgentRuntimeCatalog')!({ ...choices, models: [{ ...model, native: { home: '/home/runner' } }] })).toThrow('unexpected field "native"');
    expect(() => resultOf('getAgentRuntimeCatalog')!({ ...choices, models: [{ ...model, displayName: 'Two\nlines' }] })).toThrow('displayName must be one line');
    const draft = {
      id: randomUUID(), createdAt: '2026-10-31T12:00:00.000Z', updatedAt: '2026-10-31T12:00:00.000Z',
      attachments: [{ id: randomUUID(), draftId: '', ordinal: 0, displayName: 'notes.txt', kind: 'text', mediaType: 'text/plain', byteCount: 25, sha256: 'a'.repeat(64), createdAt: '2026-10-31T12:00:00.000Z' }]
    };
    draft.attachments[0]!.draftId = draft.id;
    expect(resultOf('stageTaskAttachmentBatch')!(draft)).toEqual(draft);
    // A staged file says nothing of where the runner keeps it.
    expect(() => resultOf('stageTaskAttachmentBatch')!({ ...draft, attachments: [{ ...draft.attachments[0], storageKey: 'files/ab/cd' }] })).toThrow('unexpected field "storageKey"');
    expect(() => resultOf('retryRun')!({ taskId, worktreePath: '/srv/task-monki/work/1' })).toThrow('unexpected field "worktreePath"');
    expect(() => resultOf('prepareWorktree')!({ outcome: 'PREPARED', worktree: { worktreePath: '/srv/task-monki/work/1' } })).toThrow('unexpected field "worktree"');
    const update = { sha: 'a'.repeat(40), ref: 'main', commits: 2, conflicts: ['src/coupon.ts'] };
    expect(resultOf('mergePullRequestUpdate')!(update)).toEqual(update);
    expect(() => resultOf('mergePullRequestUpdate')!({ ...update, worktreePath: '/srv/task-monki/work/1' })).toThrow('unexpected field "worktreePath"');
    expect(() => resultOf('mergePullRequestUpdate')!({ ...update, conflicts: Array.from({ length: 101 }, (_, index) => `f${index}`) })).toThrow('conflicts must be a bounded list');
    const replies = { posted: 1, resolved: 0, requested: [], failed: [{ discussionId: 'PRRT_1', error: 'GitHub did not take this reply.' }] };
    expect(resultOf('replyToPullRequest')!(replies)).toEqual(replies);
    expect(() => resultOf('replyToPullRequest')!({ ...replies, failed: [{ discussionId: 'PRRT_1', error: 'x', stack: 'at /home/runner' }] })).toThrow('unexpected field "stack"');
    expect(() => resultOf('rerunPullRequestChecks')!({ started: -1 })).toThrow('started must be a count');
  });

  // Neither may carry a link to elsewhere, GitHub's or the runner's own words, another repository's
  // items, a path outside the repository, or files.
  it('passes on a listing and a refinement only as Task Monki rebuilds them', () => {
    const repository = { provider: 'GITHUB', host: 'github.com', path: 'acme/coupons', remoteName: 'origin' };
    const item = (number: number, extra: Record<string, unknown> = {}) => ({
      ref: { repository: { provider: 'GITHUB', host: 'github.com', path: 'acme/coupons' }, kind: 'PULL_REQUEST', number },
      url: `https://github.com/acme/coupons/pull/${number}`, title: 'Round the coupon', state: 'OPEN', ...extra
    });
    const listing = { repositories: [repository], remote: repository, items: [item(12, { headRefName: 'round', checks: 'PASSING' })], exact: false };
    expect(remoteWorkListingResult(listing)).toEqual(listing);
    const refusals: Array<[unknown, string]> = [
      [{ ...listing, items: [item(12, { url: 'https://evil.example/acme/coupons/pull/12' })] }, 'url must be the item\'s own address'],
      [{ ...listing, items: [{ ...item(12), ref: { ...item(12).ref, repository: { provider: 'GITHUB', host: 'github.com', path: 'acme/other' } }, url: 'https://github.com/acme/other/pull/12' }] }, 'an item belongs to the repository listed'],
      [{ ...listing, repositories: [repository, { ...repository, path: 'acme/other', remoteName: 'upstream' }] }, 'repositories must be the repository\'s own'],
      [{ ...listing, items: [], unavailable: { code: 'FAILED', message: 'gh: Bad credentials (HTTP 401) at /home/runner/.config' } }, 'unavailable.message must be the runner\'s words'],
      [{ ...listing, items: Array.from({ length: 31 }, (_, index) => item(index + 1)) }, 'items must be a page of a listing'],
      [{ ...listing, items: [item(12, { title: 'Round\u0000the coupon' })] }, 'title must be one line of text'],
      [{ ...listing, items: [item(12, { existingTaskId: randomUUID() })] }, 'an existing task names its title and phase']
    ];
    for (const [value, problem] of refusals) expect(() => remoteWorkListingResult(value), problem).toThrow(problem);
    expect(remoteWorkListingResult({ repositories: [repository], items: [], exact: false, unavailable: { code: 'SIGNED_OUT', message: REMOTE_WORK_UNAVAILABLE_WORDS.SIGNED_OUT } }).unavailable?.code).toBe('SIGNED_OUT');

    const refined = {
      prompt: 'Round the discount down in src/coupon.ts.', titleSuggestion: 'Round the coupon', source: 'model',
      evidence: { repositoryInspection: 'focused', repositoryFilesInspected: ['src/coupon.ts'], attachmentIdsInspected: [], attachmentIdsReferenced: [] }
    };
    expect(refinementResult(refined)).toEqual(refined);
    expect(refinementResult({ ...refined, source: 'unchanged-fallback', warning: REFINEMENT_KEPT }).warning).toBe(REFINEMENT_KEPT);
    for (const [value, problem] of [
      [{ ...refined, evidence: { ...refined.evidence, repositoryFilesInspected: ['/home/runner/work/.env'] } }, 'a file inspected must name a file inside the worktree'],
      [{ ...refined, evidence: { ...refined.evidence, repositoryFilesInspected: ['../secrets.txt'] } }, 'a file inspected must name a file inside the worktree'],
      [{ ...refined, evidence: { ...refined.evidence, attachmentIdsInspected: [randomUUID()] } }, 'nothing is attached through a hub'],
      [{ ...refined, warning: 'codex exited: ENOENT /usr/local/bin/codex' }, 'warning must be the runner\'s words']
    ] as Array<[unknown, string]>) expect(() => refinementResult(value), problem).toThrow(problem);
  });

  it('gives every remote command a delivery and no read one, and steers with a request only live', () => {
    for (const op of REMOTE_OPERATION_NAMES) {
      expect(HOST_OPERATIONS[op].remote!.delivery === undefined, op).toBe(HOST_OPERATIONS[op].kind === 'query');
    }
    const steered = { taskId, requestId: randomUUID(), mode: 'STEER', runId: randomUUID(), text: 'Round it down.' } as const;
    expect(isLiveCommand('acceptRequest', steered)).toBe(true);
    expect(isLiveCommand('acceptRequest', { ...steered, mode: 'QUEUE' })).toBe(false);
  });
});
