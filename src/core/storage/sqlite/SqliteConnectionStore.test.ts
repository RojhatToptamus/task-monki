import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentExecutionContext, AgentOwnerScope } from '../../../shared/agentRuntime';
import { effectiveConnectionId } from '../../../shared/connections';
import { createAgentSessionAccessEpoch } from '../../agent/AgentRuntimeOwnership';
import type { CreateRuntimeSessionInput } from '../../agent/AgentRuntimeStore';
import { SqliteAgentRuntimeStore } from '../SqliteAgentRuntimeStore';
import { AppDatabase } from './AppDatabase';
import { APP_DATABASE_SCHEMA_VERSION } from './DatabaseSchema';
import { ManagedFileStore } from './ManagedFileStore';
import { SqliteConnectionStore } from './SqliteConnectionStore';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-connections-store-'));
  roots.push(root);
  return root;
}

const owner: AgentOwnerScope = { kind: 'TASK', taskId: 'task-1' };

function context(): AgentExecutionContext {
  const primaryCwd = path.join(path.parse(process.cwd()).root, 'tmp', 'connections-primary');
  return {
    attestation: { status: 'ATTESTED' },
    repositoryAccess: 'READ_ONLY',
    primaryCwd,
    readRoots: [{ canonicalPath: primaryCwd, kind: 'EMPTY_MANAGED' }],
    managedAttachments: [],
    permissionProfileHash: 'a'.repeat(64),
    modelSettings: { model: 'gpt-test', sandbox: 'READ_ONLY', approvalPolicy: 'NEVER', networkAccess: false },
    externalTools: { network: false, webSearch: 'disabled', mcpServers: false, apps: false, dynamicTools: false },
    clientOperationId: 'session-operation'
  };
}

function session(id: string, connection: { connectionId?: string; accountHash?: string } = {}): CreateRuntimeSessionInput {
  const executionContext = context();
  return {
    id,
    owner,
    accessEpoch: createAgentSessionAccessEpoch({
      owner, sessionId: id, epoch: 1, runtimeId: 'codex', model: 'gpt-test', executionContext, createdAt: '2026-11-20T00:00:00.000Z'
    }),
    executionContext,
    clientOperationId: `${id}-operation`,
    runtimeId: 'codex',
    role: 'PRIMARY',
    relationshipState: 'ROOT',
    status: 'NOT_MATERIALIZED',
    materialized: false,
    requestedSettings: executionContext.modelSettings,
    taskContext: { iterationId: 'iteration-1', worktreeId: 'worktree-1', worktreePath: executionContext.primaryCwd },
    ...connection
  };
}

describe('provider connections', () => {
  it('keeps a connection\'s identity and state with no secret, and refuses what disagrees', async () => {
    const root = await directory();
    const database = await AppDatabase.open(path.join(root, 'task-monki.sqlite3'), { acquireLease: false });
    try {
      expect(database.schemaVersion).toBe(APP_DATABASE_SCHEMA_VERSION);
      const store = new SqliteConnectionStore(database);
      const created = await store.create({ id: 'conn-1', kind: 'chatgpt-plan', runtimeId: 'codex', state: 'disconnected' });
      expect(await store.create({ ...created, state: 'connected' })).toEqual(created);
      const connected = await store.update('conn-1', 0, { state: 'connected', accountHash: 'hash-maya', planLabel: 'Plus' });
      expect(connected).toMatchObject({ state: 'connected', accountHash: 'hash-maya', planLabel: 'Plus', recordRevision: 1 });
      await expect(store.update('conn-1', 0, { state: 'expired' })).rejects.toThrow('changed before');
      const failed = await store.update('conn-1', 1, { state: 'error', errorCode: 'SIGN_IN_FAILED', accountHash: undefined, planLabel: undefined });
      expect(failed.accountHash).toBeUndefined();
      expect(await store.get('conn-1')).toEqual(failed);
      // An error always says which; a kind is one a runtime could declare.
      await expect(store.update('conn-1', 2, { state: 'error', errorCode: undefined })).rejects.toThrow('error code');
      await expect(database.write((transaction) => transaction.run(
        `INSERT INTO provider_connections (id, kind, runtime_id, state, created_at, updated_at)
         VALUES ('bad', 'Open AI key', 'codex', 'connected', 'now', 'now')`
      ))).rejects.toThrow('CHECK constraint failed');
      await store.create({ id: 'conn-2', kind: 'claude-plan', runtimeId: 'claude-agent-acp', state: 'disconnected' });
      expect((await store.list()).map(({ id }) => id)).toEqual(['conn-1', 'conn-2']);
      // One active source of each provider.
      await store.setActiveSource('codex', 'conn-1');
      await store.setActiveSource('codex', 'system:codex');
      await store.setActiveSource('claude-agent-acp', 'conn-2');
      expect(await store.activeSources()).toEqual({ codex: 'system:codex', 'claude-agent-acp': 'conn-2' });
      await store.delete('conn-2');
      expect(await store.get('conn-2')).toBeUndefined();
      // No column can hold a key or an account's name.
      const columns = await database.read((reader) => reader.all<{ name: string }>('SELECT name FROM pragma_table_info(\'provider_connections\')'));
      expect(columns.map(({ name }) => name).filter((name) => /key|secret|token|label|email/u.test(name) && name !== 'plan_label')).toEqual([]);
    } finally {
      await database.close();
    }
  });

  it('records a session\'s connection and account and a run\'s billing beside their payloads', async () => {
    const root = await directory();
    const database = await AppDatabase.open(path.join(root, 'task-monki.sqlite3'), { acquireLease: false });
    const store = new SqliteAgentRuntimeStore(database, new ManagedFileStore(path.join(root, 'files')), path.join(root, 'journals'));
    try {
      const own = await store.createSession(session('own'));
      const plan = await store.createSession(session('plan', { connectionId: 'conn-1', accountHash: 'hash-maya' }));
      // A fork runs on its parent's connection and account; a session's settings name it too.
      expect(await store.createSession({ ...session('fork'), forkedFromSessionId: plan.id })).toMatchObject({ connectionId: 'conn-1', accountHash: 'hash-maya' });
      const named = session('named');
      expect(await store.createSession({ ...named, requestedSettings: { ...named.requestedSettings, connectionId: 'conn-2' } })).toMatchObject({ connectionId: 'conn-2' });
      const conflicting = session('conflicting', { connectionId: 'conn-1' });
      await expect(store.createSession({ ...conflicting, requestedSettings: { ...conflicting.requestedSettings, connectionId: 'conn-2' } }))
        .rejects.toThrow('disagrees with its settings');
      // Naming the system connection is naming none.
      expect((await store.createSession(session('system', { connectionId: 'system:codex' }))).connectionId).toBeUndefined();
      await store.createRun({
        id: 'run-1', owner, scope: { kind: 'TASK', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' },
        sessionId: plan.id, sessionAccessEpoch: 1, purpose: 'TASK_IMPLEMENTATION', generationKey: 'generation',
        clientOperationId: 'run-operation', requestedSettings: plan.requestedSettings,
        promptArtifactId: 'run-1-prompt', outputArtifactId: 'run-1-output', diagnosticArtifactId: 'run-1-diagnostics',
        billing: { connectionId: 'conn-1', kind: 'chatgpt-plan', plan: 'Plus', accountHash: 'hash-maya' }
      });
      const rows = await database.read((reader) => [
        reader.all('SELECT id, connection_id, account_hash FROM runtime_sessions ORDER BY id'),
        reader.all('SELECT id, connection_id FROM runtime_runs')
      ]);
      expect(rows).toEqual([
        [
          { id: 'fork', connection_id: 'conn-1', account_hash: 'hash-maya' },
          { id: 'named', connection_id: 'conn-2', account_hash: null },
          { id: 'own', connection_id: null, account_hash: null },
          { id: 'plan', connection_id: 'conn-1', account_hash: 'hash-maya' },
          { id: 'system', connection_id: null, account_hash: null }
        ],
        [{ id: 'run-1', connection_id: 'conn-1' }]
      ]);
      // "Billed to" survives the connection: the run keeps its account and plan as they were.
      const reopened = new SqliteAgentRuntimeStore(database, new ManagedFileStore(path.join(root, 'files')), path.join(root, 'journals'));
      expect((await reopened.getRun('run-1'))?.billing).toEqual({ connectionId: 'conn-1', kind: 'chatgpt-plan', plan: 'Plus', accountHash: 'hash-maya' });
      expect(effectiveConnectionId('codex', (await reopened.getSession(own.id))?.connectionId)).toBe('system:codex');
      await reopened.close();
    } finally {
      await store.close();
      await database.close();
    }
  });
});
