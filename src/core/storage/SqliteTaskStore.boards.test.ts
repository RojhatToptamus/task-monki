import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { CreateBoardRequest } from '../../shared/contracts';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import { SqliteTaskStore } from './SqliteTaskStore';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import type { ApplicationPersistence } from './sqlite/ApplicationPersistence';

const persistenceByTaskStore = new WeakMap<SqliteTaskStore, ApplicationPersistence>();

async function createStore(profileRoot: string): Promise<SqliteTaskStore> {
  const persistence = await openTestPersistence(profileRoot);
  persistenceByTaskStore.set(persistence.tasks, persistence);
  return persistence.tasks;
}

function closeStore(store: SqliteTaskStore): Promise<void> {
  const persistence = persistenceByTaskStore.get(store);
  if (!persistence) throw new Error('Task store does not belong to this test fixture.');
  return persistence.close();
}

describe('SqliteTaskStore boards', () => {
  it('persists saved filters without storing task membership', async () => {
    const dir = await testDirectory('task-monki-boards-');
    const store = await createStore(dir);
    const repository = await addTestRepository(store, path.join(dir, 'repository'));
    const task = await store.createTask({
      title: 'Authoritative task',
      prompt: 'Stay independent from boards.',
      repositoryId: repository.id
    });

    const board = await store.createBoard({
      name: ' Review work ',
      color: 'BLUE',
      repositoryIds: [repository.id],
      workflowPhases: ['REVIEW', 'IN_REVIEW'],
      locations: ['RUNNER', 'LOCAL', 'RUNNER']
    });
    expect(board).toMatchObject({
      name: 'Review work',
      color: 'BLUE',
      repositoryIds: [repository.id],
      workflowPhases: ['REVIEW', 'IN_REVIEW'],
      // Each location once, in the app's order.
      locations: ['LOCAL', 'RUNNER']
    });
    expect(task).not.toHaveProperty('boardId');
    expect(task).not.toHaveProperty('boardIds');

    const updated = await store.updateBoard({
      boardId: board.id,
      name: 'Ready work',
      color: 'ROSE',
      repositoryIds: [],
      workflowPhases: ['READY'],
      locations: ['RUNNER']
    });
    expect(updated).toMatchObject({ name: 'Ready work', color: 'ROSE', repositoryIds: [], locations: ['RUNNER'] });
    await closeStore(store);

    const reloaded = await createStore(dir);
    expect((await reloaded.snapshot()).boards).toEqual([updated]);
    await reloaded.deleteBoard(board.id);
    const snapshot = await reloaded.snapshot();
    expect(snapshot.boards).toEqual([]);
    expect(snapshot.tasks.map((candidate) => candidate.id)).toContain(task.id);
    await closeStore(reloaded);
  });

  it('rejects filters that reference an unknown repository', async () => {
    const dir = await testDirectory('task-monki-board-invalid-');
    const store = await createStore(dir);
    await expect(
      store.createBoard({
        name: 'Unknown repository',
        color: 'NEUTRAL',
        repositoryIds: ['missing'],
        workflowPhases: [],
        locations: []
      })
    ).rejects.toThrow('unknown repository');
  });

  it('refuses a saved view whose locations are missing or not a location', async () => {
    const dir = await testDirectory('task-monki-board-location-');
    const store = await createStore(dir);
    const base = { name: 'Runner work', color: 'NEUTRAL' as const, repositoryIds: [], workflowPhases: [] };
    // A request without locations, and one naming an unknown place.
    await expect(store.createBoard(base as unknown as CreateBoardRequest)).rejects.toThrow('Board filter is invalid.');
    await expect(store.createBoard({ ...base, locations: ['CLOUD'] } as unknown as CreateBoardRequest)).rejects.toThrow('Board filter is invalid.');
    // Named repositories are this computer's, so a view of them can never hold Runner tasks alone.
    const repository = await addTestRepository(store, path.join(dir, 'repository'));
    await expect(store.createBoard({ ...base, repositoryIds: [repository.id], locations: ['RUNNER'] })).rejects.toThrow('holds no runner tasks');
    expect((await store.snapshot()).boards).toEqual([]);
    await closeStore(store);
  });

  it('rejects saved-view colors outside the fixed palette', async () => {
    const dir = await testDirectory('task-monki-board-color-');
    const store = await createStore(dir);
    const invalidInput = {
      name: 'Invalid color',
      color: 'ORANGE',
      repositoryIds: [],
      workflowPhases: [],
      locations: []
    } as unknown as CreateBoardRequest;

    await expect(store.createBoard(invalidInput)).rejects.toThrow('Board filter is invalid.');
  });

  it.each(['["CLOUD"]', '["RUNNER","RUNNER"]', '["RUNNER","LOCAL"]'])('refuses stored locations the store would not have written: %s', async (stored) => {
    const dir = await testDirectory('task-monki-board-order-');
    const store = await createStore(dir);
    await store.createBoard({ name: 'Both', color: 'GREEN', repositoryIds: [], workflowPhases: [], locations: ['LOCAL', 'RUNNER'] });
    await closeStore(store);
    const tampered = new DatabaseSync(path.join(dir, 'storage', 'task-monki.sqlite3'));
    tampered.exec(`UPDATE boards SET payload_json = json_set(payload_json, '$.locations', json('${stored}'));`);
    tampered.close();
    await expect(createStore(dir).then((reopened) => reopened.snapshot())).rejects.toThrow('boards contains an invalid record');
  });
});
