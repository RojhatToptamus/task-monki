import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION
} from '../../shared/agent';
import { AppDatabase } from '../storage/sqlite/AppDatabase';
import {
  AppSettingsStore,
  MemoryAppSettingsStore,
  normalizeAppSettings
} from './AppSettingsStore';

const databases: AppDatabase[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('AppSettingsStore', () => {
  it('initializes normalized defaults in the application database', async () => {
    const { database } = await createDatabase();
    const store = new AppSettingsStore(database);

    await expect(store.get()).resolves.toMatchObject({
      schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION,
      theme: 'dark',
      themePreset: 'graphite',
      autoInstallUpdatesOnQuit: true,
      firstLaunchSetupCompleted: false,
      externalExecutables: {
        gitExecutablePath: null
      },
      runtimeExecutablePaths: {},
      runtimeOptions: {}
    });
    const stored = await database.read((reader) =>
      reader.get<{ record_revision: number; settings_json: string }>(
        'SELECT record_revision, settings_json FROM app_settings WHERE singleton_id = 1'
      )
    );
    expect(stored?.record_revision).toBe(0);
    expect(JSON.parse(stored!.settings_json)).toEqual(DEFAULT_TASK_MANAGER_APP_SETTINGS);
  });

  it('persists settings across database reopen', async () => {
    const { database, databasePath } = await createDatabase();
    const store = new AppSettingsStore(database);
    await store.update({ theme: 'dark', selectedRepositoryId: 'repository-1' });
    await closeDatabase(database);

    const reopened = await AppDatabase.open(databasePath);
    databases.push(reopened);

    await expect(new AppSettingsStore(reopened).get()).resolves.toMatchObject({
      theme: 'dark',
      selectedRepositoryId: 'repository-1'
    });
  });

  it('keeps a commit author that Git can record, and refuses any other', async () => {
    const store = new MemoryAppSettingsStore();
    await expect(store.update({ commitIdentity: { name: 'Dana Reyes', email: 'dana' } })).rejects.toThrow('email address');
    await expect(store.update({ commitIdentity: { name: '...', email: 'dana@example.invalid' } })).rejects.toThrow('Enter a name');
    expect((await store.update({ commitIdentity: { name: ' Dana Reyes ', email: 'dana@example.invalid' } })).commitIdentity)
      .toEqual({ name: 'Dana Reyes', email: 'dana@example.invalid' });
  });

  it('persists exact Discourse defaults without changing other preferences, including unavailable selections', async () => {
    const { database, databasePath } = await createDatabase();
    const store = new AppSettingsStore(database);
    const before = await store.get();
    expect(before.discourseDefaults).toBeUndefined();
    const discourseDefaults = {
      policy: 'CHAT' as const,
      responderProfileIds: ['builtin.lead' as const],
      agents: [
        { agentProfileId: 'builtin.lead' as const, runtimeId: 'codex', modelId: 'exact-unavailable-model', reasoningEffort: 'high' },
        { agentProfileId: 'builtin.verifier' as const, runtimeId: 'grok-acp', modelId: 'grok-4.6', reasoningEffort: 'low' }
      ]
    };
    expect(await store.update({ discourseDefaults })).toEqual({ ...before, discourseDefaults });
    await expect(store.update({ discourseDefaults: { ...discourseDefaults, agents: [...discourseDefaults.agents, discourseDefaults.agents[0]!] } })).rejects.toThrow('Discourse defaults are invalid');
    expect((await store.get()).discourseDefaults).toEqual(discourseDefaults);
    await closeDatabase(database);
    const reopened = await AppDatabase.open(databasePath);
    databases.push(reopened);
    expect((await new AppSettingsStore(reopened).get()).discourseDefaults).toEqual(discourseDefaults);
  });

  it('preserves exact profile text and rolls back failed edits and deletions', async () => {
    const { database, databasePath } = await createDatabase();
    const store = new AppSettingsStore(database);
    const instructions = '  Inspect real inputs.\n\nUse café fixtures.\t\n';
    const saved = await store.saveAgentProfile({ name: 'Testing', description: '', instructions });
    const profile = saved.agentProfiles[0]!;
    expect(profile.instructions).toBe(instructions);
    await expect(store.saveAgentProfile({ name: 'testing', description: '', instructions: 'Duplicate name' })).rejects.toThrow('already exists');
    await expect(store.saveAgentProfile({ ...profile, tools: ['shell'] } as typeof profile)).rejects.toThrow('only a name');
    expect((await store.get()).agentProfiles).toEqual([profile]);
    await Promise.all([
      store.saveAgentProfile({ ...profile, description: 'Inspect producer and consumer.' }),
      store.update({ autoInstallUpdatesOnQuit: false })
    ]);
    const updated = await store.get();
    await expect(database.write(async () => {
      await store.deleteAgentProfile(profile.id);
      expect((await store.get()).agentProfiles).toEqual([]);
      throw new Error('abort profile deletion');
    })).rejects.toThrow('abort profile deletion');
    expect(await store.get()).toEqual(updated);
    await closeDatabase(database);
    const reopened = await AppDatabase.open(databasePath);
    databases.push(reopened);
    const reloaded = new AppSettingsStore(reopened);
    expect(await reloaded.get()).toEqual(updated);
    expect((await reloaded.get()).agentProfiles[0]?.instructions).toBe(instructions);
    await reloaded.deleteAgentProfile(profile.id);
    expect((await new AppSettingsStore(reopened).get()).agentProfiles).toEqual([]);
  });

  it('does not publish settings from a rolled-back outer transaction', async () => {
    const { database } = await createDatabase();
    const store = new AppSettingsStore(database);
    await store.get();

    await expect(
      database.write(async () => {
        await store.update({ theme: 'light' });
        expect((await store.get()).theme).toBe('light');
        throw new Error('abort transaction');
      })
    ).rejects.toThrow('abort transaction');

    expect((await store.get()).theme).toBe('dark');
    const stored = await database.read((reader) =>
      reader.get<{ settings_json: string }>(
        'SELECT settings_json FROM app_settings WHERE singleton_id = 1'
      )
    );
    expect(JSON.parse(stored!.settings_json)).toMatchObject({ theme: 'dark' });
  });

  it('rejects first initialization inside an outer transaction', async () => {
    const { database } = await createDatabase();
    const store = new AppSettingsStore(database);

    await expect(
      database.write(() => store.update({ theme: 'light' }))
    ).rejects.toThrow('must be initialized before joining an outer database transaction');

    await expect(store.get()).resolves.toMatchObject({ theme: 'dark' });
  });

  it('fails closed on invalid current settings without rewriting them', async () => {
    const { database } = await createDatabase();
    const invalidSettings = JSON.stringify({
      schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION
    });
    await database.write((transaction) => {
      transaction.run(
        `INSERT INTO app_settings (
           singleton_id, record_revision, settings_json, updated_at
         ) VALUES (1, 4, ?, ?)`,
        [invalidSettings, '2026-08-29T10:00:00.000Z']
      );
    });

    await expect(new AppSettingsStore(database).get()).rejects.toThrow('is invalid');
    await expect(
      database.read((reader) =>
        reader.get<{ settings_json: string }>(
          'SELECT settings_json FROM app_settings WHERE singleton_id = 1'
        )
      )
    ).resolves.toEqual({ settings_json: invalidSettings });
  });

  it('merges nested patches without resetting sibling settings', async () => {
    const store = new MemoryAppSettingsStore({
      runtimeOptions: { codex: { webSearch: 'cached', mcpServers: 'on' }, gone: { kept: 'yes' } },
      externalExecutables: {
        gitExecutablePath: '/usr/bin/git'
      }
    });

    const settings = await store.update({
      runtimeOptions: { codex: { apps: 'on' } }
    });

    // One agent's options merge over those it has; another agent's, one with no adapter here included, stay.
    expect(settings.runtimeOptions).toEqual({ codex: { webSearch: 'cached', mcpServers: 'on', apps: 'on' }, gone: { kept: 'yes' } });
    expect(settings.externalExecutables).toEqual({ gitExecutablePath: '/usr/bin/git' });
    await expect(store.update({ runtimeOptions: { codex: { apps: '' } } })).rejects.toThrow('Agent options must be text values');
  });

  it('stores the dedicated Preview recipe generation selection', async () => {
    const store = new MemoryAppSettingsStore();

    await expect(
      store.update({
        previewRecipeGenerationRuntimeId: 'opencode',
        previewRecipeGenerationModel: 'openai/gpt-5',
        previewRecipeGenerationModelProvider: 'openai'
      })
    ).resolves.toMatchObject({
      previewRecipeGenerationRuntimeId: 'opencode',
      previewRecipeGenerationModel: 'openai/gpt-5',
      previewRecipeGenerationModelProvider: 'openai'
    });
  });

  it('stores repository selection as an ID-only UI preference', async () => {
    const store = new MemoryAppSettingsStore();

    const settings = await store.update({ selectedRepositoryId: 'repository-1' });

    expect(settings.firstLaunchSetupCompleted).toBe(false);
    expect(settings.selectedRepositoryId).toBe('repository-1');
  });

  it.each([0, 2, 15])('rejects unsupported settings schema %s', (schemaVersion) => {
    expect(() => normalizeAppSettings({ schemaVersion })).toThrow(
      `Unsupported Task Monki app settings schema ${schemaVersion}`
    );
  });

  it('persists only supported theme presets', async () => {
    const store = new MemoryAppSettingsStore();

    await expect(store.update({ themePreset: 'nocturne' })).resolves.toMatchObject({
      themePreset: 'nocturne'
    });
    await expect(store.update({ themePreset: 'unknown' as 'graphite' })).rejects.toThrow(
      'Theme preset is not supported.'
    );
  });

  it('rejects incomplete current-schema settings instead of filling defaults', () => {
    expect(() =>
      normalizeAppSettings({ schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION })
    ).toThrow(`Task Monki app settings schema ${TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION} is invalid`);
  });

  it('bounds UTF-8 profile instructions without replacing a valid saved entry', async () => {
    const store = new MemoryAppSettingsStore();
    const settings = await store.saveAgentProfile({
      name: 'Protocol', description: '', instructions: 'é'.repeat(8 * 1024)
    });
    const profile = settings.agentProfiles[0]!;
    await expect(async () => store.saveAgentProfile({ ...profile, instructions: `${profile.instructions}é` })).rejects.toThrow('16 KB');
    await expect(async () => store.saveAgentProfile({ ...profile, instructions: ' \n\t' })).rejects.toThrow('required');
    expect((await store.get()).agentProfiles).toEqual([profile]);
  });

  it('normalizes empty executable path updates as auto-detect', async () => {
    const store = new MemoryAppSettingsStore({
      externalExecutables: {
        gitExecutablePath: '/usr/bin/git'
      }
    });

    await expect(
      store.update({
        externalExecutables: {
          gitExecutablePath: ''
        }
      })
    ).resolves.toMatchObject({
      externalExecutables: {
        gitExecutablePath: null
      }
    });
  });

});

async function createDatabase(): Promise<{ database: AppDatabase; databasePath: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-settings-'));
  roots.push(root);
  const databasePath = path.join(root, 'task-monki.sqlite3');
  const database = await AppDatabase.open(databasePath);
  databases.push(database);
  return { database, databasePath };
}

async function closeDatabase(database: AppDatabase): Promise<void> {
  await database.close();
  databases.splice(databases.indexOf(database), 1);
}
