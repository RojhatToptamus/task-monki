import { describe, expect, it } from 'vitest';
import { TASK_STORE_SCHEMA_VERSION, type Board, type BoardSnapshot } from '../../../shared/contracts';
import { LOCAL_FACTS, type HostClient } from '../hostClient';
import { hostStores } from './hostStore';

const view = (id: string): Board => ({
  id, name: id, color: 'NEUTRAL', repositoryIds: [], workflowPhases: [], locations: [],
  createdAt: '2026-10-31T10:00:00.000Z', updatedAt: '2026-10-31T10:00:00.000Z'
});
const board = (boards: Board[]): BoardSnapshot => ({ schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [], boards, tasks: [], interactionRequests: [] });

/** This computer's host, whose board reads answer when the test says. */
function host() {
  const reads: Array<(snapshot: BoardSnapshot) => void> = [];
  const ops = {
    getBoardSnapshot: () => new Promise<BoardSnapshot>((resolve) => { reads.push(resolve); }),
    createBoard: async () => view('saved'),
    deleteBoard: async () => undefined,
    getAppSettings: async () => ({})
  };
  const raw = { facts: LOCAL_FACTS, ops, native: {}, onEvent: () => () => undefined, watch: () => () => undefined, previewSecrets: false } as unknown as HostClient;
  return { raw, answer: (index: number, boards: Board[]) => reads[index]!(board(boards)) };
}

describe('This computer\'s saved views', () => {
  it('never lets a board read asked before a save or a delete undo it', async () => {
    const { raw, answer } = host();
    const { host: workspaceHost, views } = hostStores(raw);
    void workspaceHost.ops.getBoardSnapshot();
    answer(0, [view('kept')]);
    expect(await views.list()).toEqual([view('kept')]);

    // A read is asked, then the person saves a view; the read answers from before the save.
    const before = workspaceHost.ops.getBoardSnapshot();
    await views.create({ name: 'saved', color: 'NEUTRAL', repositoryIds: [], workflowPhases: [], locations: [] });
    answer(1, [view('kept')]);
    await before;
    expect(await views.list()).toEqual([view('saved'), view('kept')]);

    // The same for a delete; a read asked after it is the truth again.
    const beforeDelete = workspaceHost.ops.getBoardSnapshot();
    await views.delete('kept');
    answer(2, [view('saved'), view('kept')]);
    await beforeDelete;
    expect(await views.list()).toEqual([view('saved')]);
    const after = workspaceHost.ops.getBoardSnapshot();
    answer(3, [view('saved'), view('elsewhere')]);
    await after;
    expect(await views.list()).toEqual([view('saved'), view('elsewhere')]);
  });

  it('gives the workspace every operation of the host as its own, as the diagnostic handle lists them', () => {
    const { host: workspaceHost } = hostStores(host().raw);
    expect(Object.keys(workspaceHost.ops).sort()).toEqual(['createBoard', 'deleteBoard', 'getAppSettings', 'getBoardSnapshot']);
  });
});
