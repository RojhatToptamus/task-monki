import { describe, expect, it, vi } from 'vitest';
import type { BoardSnapshot } from '../../shared/contracts';
import { TASK_STORE_SCHEMA_VERSION } from '../../shared/contracts';
import { createTaskDataReadCoordinator } from './taskDataReadCoordinator';

describe('createTaskDataReadCoordinator', () => {
  it('does not let an older board read replace a newer result', async () => {
    const first = deferred<BoardSnapshot>();
    const second = deferred<BoardSnapshot>();
    const applyBoard = vi.fn();
    const coordinator = createTaskDataReadCoordinator({
      readBoard: vi.fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
      applyBoard,
      reportBoardError: vi.fn()
    });

    const firstRead = coordinator.refreshBoard();
    const secondRead = coordinator.refreshBoard();
    second.resolve(board('new'));
    await secondRead;
    first.resolve(board('old'));
    await firstRead;

    expect(applyBoard).toHaveBeenCalledTimes(1);
    expect(applyBoard).toHaveBeenCalledWith(board('new'));
  });
});

function board(title: string): BoardSnapshot {
  return {
    schemaVersion: TASK_STORE_SCHEMA_VERSION,
    repositories: [],
    boards: [],
    tasks: [{
      id: title,
      title,
      repositoryId: 'repository',
      workflowPhase: 'READY',
      completionPolicy: 'LOCAL_ACCEPTANCE',
      updatedAt: '2026-07-26T00:00:00.000Z',
      projection: {
        agentRun: 'IDLE',
        worktree: 'NOT_CREATED',
        git: 'UNKNOWN',
        githubPullRequest: 'NOT_CREATED',
        ciChecks: 'NOT_APPLICABLE',
        reviews: 'NOT_APPLICABLE',
        merge: 'NOT_APPLICABLE',
        branchPublication: 'NOT_PUSHED',
        health: 'INFO',
        summary: title,
        updatedAt: '2026-07-26T00:00:00.000Z',
        agentReview: {
          status: 'NOT_RUN',
          effectiveStatus: 'NOT_RUN',
          hasResult: false,
          findingCounts: {}
        }
      }
    }],
    interactionRequests: []
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}
