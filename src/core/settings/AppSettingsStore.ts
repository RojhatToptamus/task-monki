import { randomUUID } from 'node:crypto';
import {
  validateAgentProfile,
  validateAgentProfileLibrary,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import type {
  ExternalExecutablePathSettings,
  TaskManagerAppSettings,
  TaskManagerThemePreference,
  TaskManagerThemePreset
} from '../../shared/agent';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  isTaskManagerThemePreset,
  MAX_CONCURRENT_AGENTS,
  TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION
} from '../../shared/agent';
import type { UpdateAppSettingsRequest } from '../../shared/contracts';
import type { GitIdentity } from '../../shared/taskCommits';
import {
  AppDatabase,
  AppDatabaseTransaction,
  type SqlRowValue
} from '../storage/sqlite/AppDatabase';
import { UserFacingError } from '../../shared/userFacingError';

export interface AppSettingsStorage {
  get(): Promise<TaskManagerAppSettings>;
  saveAgentProfile(input: SaveAgentProfileRequest): Promise<TaskManagerAppSettings>;
  deleteAgentProfile(profileId: string): Promise<TaskManagerAppSettings>;
  update(input: UpdateAppSettingsRequest): Promise<TaskManagerAppSettings>;
}

export class AppSettingsStore implements AppSettingsStorage {
  private settings: TaskManagerAppSettings = DEFAULT_TASK_MANAGER_APP_SETTINGS;
  private recordRevision = 0;
  private loaded = false;
  private initialization?: Promise<void>;

  constructor(
    private readonly database: AppDatabase,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  async get(): Promise<TaskManagerAppSettings> {
    await this.init();
    return this.database.read((reader) => {
      const local =
        reader instanceof AppDatabaseTransaction
          ? reader.getLocal<SettingsTransactionState>(this)
          : undefined;
      return cloneSettings(local?.settings ?? this.settings);
    });
  }

  async update(input: UpdateAppSettingsRequest): Promise<TaskManagerAppSettings> {
    return this.mutate((current) => mergeAppSettings(current, input));
  }

  saveAgentProfile(input: SaveAgentProfileRequest): Promise<TaskManagerAppSettings> {
    return this.mutate((current) => saveProfile(current, input));
  }

  deleteAgentProfile(profileId: string): Promise<TaskManagerAppSettings> {
    return this.mutate((current) => deleteProfile(current, profileId));
  }

  private async mutate(
    change: (current: TaskManagerAppSettings) => TaskManagerAppSettings
  ): Promise<TaskManagerAppSettings> {
    await this.init();
    return this.database.write((transaction) => {
      const local = transaction.getOrCreateLocal<SettingsTransactionState>(this, () => {
        const state: SettingsTransactionState = {
          settings: cloneSettings(this.settings),
          recordRevision: this.recordRevision,
          publishRegistered: false
        };
        return state;
      });
      if (!local.publishRegistered) {
        local.publishRegistered = true;
        transaction.afterCommit(() => {
          this.settings = cloneSettings(local.settings);
          this.recordRevision = local.recordRevision;
        });
      }
      const candidate = change(local.settings);
      const nextRevision = local.recordRevision + 1;
      const result = transaction.run(
        `UPDATE app_settings
         SET record_revision = ?, settings_json = ?, updated_at = ?
         WHERE singleton_id = 1 AND record_revision = ?`,
        [nextRevision, JSON.stringify(candidate), this.now(), local.recordRevision]
      );
      if (Number(result.changes) !== 1) {
        throw new Error('Application settings changed before they could be updated.');
      }
      local.settings = candidate;
      local.recordRevision = nextRevision;
      return cloneSettings(candidate);
    });
  }

  private async init(): Promise<void> {
    if (this.loaded) return;
    if (this.database.hasCurrentWriteTransaction()) {
      throw new Error(
        'Application settings must be initialized before joining an outer database transaction.'
      );
    }
    this.initialization ??= this.initialize().finally(() => {
      this.initialization = undefined;
    });
    await this.initialization;
  }

  private async initialize(): Promise<void> {
    const stored = await this.database.read((reader) =>
      reader.get<{
        record_revision: SqlRowValue;
        settings_json: SqlRowValue;
      }>(
        `SELECT record_revision, settings_json
         FROM app_settings
         WHERE singleton_id = 1`
      )
    );
    if (!stored) {
      const defaults = normalizeAppSettings(DEFAULT_TASK_MANAGER_APP_SETTINGS);
      await this.database.write((transaction) => {
        transaction.run(
          `INSERT INTO app_settings (
             singleton_id, record_revision, settings_json, updated_at
           ) VALUES (1, 0, ?, ?)
           ON CONFLICT(singleton_id) DO NOTHING`,
          [JSON.stringify(defaults), this.now()]
        );
      });
      const created = await this.database.read((reader) =>
        reader.get<{ record_revision: SqlRowValue; settings_json: SqlRowValue }>(
          `SELECT record_revision, settings_json
           FROM app_settings
           WHERE singleton_id = 1`
        )
      );
      if (!created) throw new Error('Application settings could not be initialized.');
      this.loadStoredSettings(created);
    } else {
      this.loadStoredSettings(stored);
    }
    this.loaded = true;
  }

  private loadStoredSettings(stored: {
    record_revision: SqlRowValue;
    settings_json: SqlRowValue;
  }): void {
    if (
      typeof stored.record_revision !== 'number' ||
      !Number.isSafeInteger(stored.record_revision) ||
      stored.record_revision < 0 ||
      typeof stored.settings_json !== 'string'
    ) {
      throw new Error('Stored application settings metadata is invalid.');
    }
    this.settings = normalizeAppSettings(JSON.parse(stored.settings_json) as unknown);
    this.recordRevision = stored.record_revision;
  }
}

interface SettingsTransactionState {
  settings: TaskManagerAppSettings;
  recordRevision: number;
  publishRegistered: boolean;
}

export class MemoryAppSettingsStore implements AppSettingsStorage {
  private settings: TaskManagerAppSettings;

  constructor(initialSettings: Partial<TaskManagerAppSettings> = {}) {
    this.settings = normalizeAppSettings({
      ...structuredClone(DEFAULT_TASK_MANAGER_APP_SETTINGS),
      ...initialSettings,
      schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION
    });
  }

  get(): Promise<TaskManagerAppSettings> {
    return Promise.resolve(cloneSettings(this.settings));
  }

  saveAgentProfile(input: SaveAgentProfileRequest): Promise<TaskManagerAppSettings> {
    this.settings = saveProfile(this.settings, input);
    return this.get();
  }

  deleteAgentProfile(profileId: string): Promise<TaskManagerAppSettings> {
    this.settings = deleteProfile(this.settings, profileId);
    return this.get();
  }

  async update(input: UpdateAppSettingsRequest): Promise<TaskManagerAppSettings> {
    this.settings = mergeAppSettings(this.settings, input);
    return cloneSettings(this.settings);
  }
}

export function normalizeAppSettings(value: unknown): TaskManagerAppSettings {
  if (!isRecord(value) || value.schemaVersion !== TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION) {
    const schemaVersion = isRecord(value) ? value.schemaVersion : undefined;
    throw new Error(
      `Unsupported Task Monki app settings schema ${String(schemaVersion)}. ` +
        'Reset the local application settings or restore a compatible backup.'
    );
  }
  const record = value;
  if (!isCurrentAppSettingsRecord(record)) {
    throw new Error(
      `Task Monki app settings schema ${TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION} is invalid. ` +
        'Reset the local application settings or restore a backup; fallback values are intentionally not applied.'
    );
  }
  validateAgentProfileLibrary(record.agentProfiles);
  if (record.discourseDefaults !== undefined) validateDiscourseDefaults(record.discourseDefaults);
  return {
    schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION,
    theme: record.theme,
    themePreset: record.themePreset,
    autoInstallUpdatesOnQuit: record.autoInstallUpdatesOnQuit,
    concurrentAgents: record.concurrentAgents,
    agentsUseChats: record.agentsUseChats,
    chatNotifications: record.chatNotifications,
    firstLaunchSetupCompleted: record.firstLaunchSetupCompleted,
    disabledRuntimeIds: [...record.disabledRuntimeIds],
    defaultRuntimeId: record.defaultRuntimeId,
    agentProfiles: structuredClone(record.agentProfiles),
    ...(record.discourseDefaults ? { discourseDefaults: structuredClone(record.discourseDefaults) } : {}),
    defaultModel: record.defaultModel,
    defaultModelProvider: record.defaultModelProvider,
    defaultReasoningEffort: record.defaultReasoningEffort,
    promptRefinementModel: record.promptRefinementModel,
    promptRefinementRuntimeId: record.promptRefinementRuntimeId,
    promptRefinementModelProvider: record.promptRefinementModelProvider,
    previewRecipeGenerationModel: record.previewRecipeGenerationModel,
    previewRecipeGenerationRuntimeId: record.previewRecipeGenerationRuntimeId,
    previewRecipeGenerationModelProvider:
      record.previewRecipeGenerationModelProvider,
    reviewModel: record.reviewModel,
    reviewRuntimeId: record.reviewRuntimeId,
    reviewModelProvider: record.reviewModelProvider,
    reviewReasoningEffort: record.reviewReasoningEffort,
    sideQuestionModel: record.sideQuestionModel,
    sideQuestionRuntimeId: record.sideQuestionRuntimeId,
    sideQuestionModelProvider: record.sideQuestionModelProvider,
    sideQuestionReasoningEffort: record.sideQuestionReasoningEffort,
    externalExecutables: { ...record.externalExecutables },
    runtimeExecutablePaths: { ...record.runtimeExecutablePaths },
    runtimeOptions: structuredClone(record.runtimeOptions),
    ...(record.commitIdentity ? { commitIdentity: { ...record.commitIdentity } } : {}),
    selectedRepositoryId: record.selectedRepositoryId
  };
}

export function mergeAppSettings(
  current: TaskManagerAppSettings,
  input: UpdateAppSettingsRequest
): TaskManagerAppSettings {
  const patch: Partial<TaskManagerAppSettings> = {};
  if (input.discourseDefaults !== undefined) {
    validateDiscourseDefaults(input.discourseDefaults);
    patch.discourseDefaults = structuredClone(input.discourseDefaults);
  }
  if (input.theme !== undefined) {
    patch.theme = normalizeTheme(input.theme);
  }
  if (input.themePreset !== undefined) {
    patch.themePreset = normalizeThemePreset(input.themePreset);
  }
  if (input.concurrentAgents !== undefined) {
    if (!isAgentCount(input.concurrentAgents)) throw new UserFacingError(`Choose 1 to ${MAX_CONCURRENT_AGENTS} agents.`);
    patch.concurrentAgents = input.concurrentAgents;
  }
  if (input.agentsUseChats !== undefined) patch.agentsUseChats = requireBoolean(input.agentsUseChats, 'agentsUseChats');
  if (input.chatNotifications !== undefined) patch.chatNotifications = requireBoolean(input.chatNotifications, 'chatNotifications');
  if (input.autoInstallUpdatesOnQuit !== undefined) {
    patch.autoInstallUpdatesOnQuit = requireBoolean(
      input.autoInstallUpdatesOnQuit,
      'autoInstallUpdatesOnQuit'
    );
  }
  if (input.firstLaunchSetupCompleted !== undefined) {
    patch.firstLaunchSetupCompleted = requireBoolean(
      input.firstLaunchSetupCompleted,
      'firstLaunchSetupCompleted'
    );
  }
  if (input.disabledRuntimeIds !== undefined) {
    patch.disabledRuntimeIds = normalizeRuntimeIds(input.disabledRuntimeIds);
  }
  if (input.defaultRuntimeId !== undefined) {
    patch.defaultRuntimeId = requireString(input.defaultRuntimeId, 'defaultRuntimeId');
  }
  if ('defaultModel' in input) {
    patch.defaultModel = normalizeOptionalString(input.defaultModel);
  }
  if ('defaultModelProvider' in input) {
    patch.defaultModelProvider = normalizeOptionalString(input.defaultModelProvider);
  }
  if ('defaultReasoningEffort' in input) {
    patch.defaultReasoningEffort = normalizeOptionalString(input.defaultReasoningEffort);
  }
  if ('promptRefinementModel' in input) {
    patch.promptRefinementModel = normalizeOptionalString(input.promptRefinementModel);
  }
  if ('promptRefinementRuntimeId' in input) {
    patch.promptRefinementRuntimeId = normalizeOptionalString(input.promptRefinementRuntimeId);
  }
  if ('promptRefinementModelProvider' in input) {
    patch.promptRefinementModelProvider = normalizeOptionalString(
      input.promptRefinementModelProvider
    );
  }
  if ('previewRecipeGenerationModel' in input) {
    patch.previewRecipeGenerationModel = normalizeOptionalString(
      input.previewRecipeGenerationModel
    );
  }
  if ('previewRecipeGenerationRuntimeId' in input) {
    patch.previewRecipeGenerationRuntimeId = normalizeOptionalString(
      input.previewRecipeGenerationRuntimeId
    );
  }
  if ('previewRecipeGenerationModelProvider' in input) {
    patch.previewRecipeGenerationModelProvider = normalizeOptionalString(
      input.previewRecipeGenerationModelProvider
    );
  }
  if ('reviewModel' in input) {
    patch.reviewModel = normalizeOptionalString(input.reviewModel);
  }
  if ('reviewRuntimeId' in input) {
    patch.reviewRuntimeId = normalizeOptionalString(input.reviewRuntimeId);
  }
  if ('reviewModelProvider' in input) {
    patch.reviewModelProvider = normalizeOptionalString(input.reviewModelProvider);
  }
  if ('reviewReasoningEffort' in input) {
    patch.reviewReasoningEffort = normalizeOptionalString(input.reviewReasoningEffort);
  }
  for (const key of ['sideQuestionModel', 'sideQuestionRuntimeId', 'sideQuestionModelProvider', 'sideQuestionReasoningEffort'] as const) {
    if (key in input) patch[key] = normalizeOptionalString(input[key]);
  }
  if (input.externalExecutables !== undefined) {
    if (!isRecord(input.externalExecutables)) {
      throw new Error('externalExecutables must be an object.');
    }
    patch.externalExecutables = normalizeExternalExecutables({
      ...current.externalExecutables,
      ...input.externalExecutables
    });
  }
  if (input.runtimeExecutablePaths !== undefined) {
    if (!isRecord(input.runtimeExecutablePaths)) {
      throw new Error('runtimeExecutablePaths must be an object.');
    }
    patch.runtimeExecutablePaths = normalizeRuntimeExecutablePaths({
      ...current.runtimeExecutablePaths,
      ...input.runtimeExecutablePaths
    });
  }
  if (input.runtimeOptions !== undefined) {
    if (!isRecord(input.runtimeOptions)) {
      throw new Error('runtimeOptions must be an object.');
    }
    const merged: Record<string, unknown> = { ...current.runtimeOptions };
    for (const [runtimeId, options] of Object.entries(input.runtimeOptions)) {
      if (!isRecord(options)) throw new Error('An agent\'s options must be an object.');
      merged[runtimeId] = { ...current.runtimeOptions[runtimeId], ...options };
    }
    if (!isRuntimeOptions(merged)) throw new Error('Agent options must be text values by agent and option.');
    patch.runtimeOptions = merged;
  }
  if (input.commitIdentity !== undefined) {
    const identity = { name: normalizeOptionalString(input.commitIdentity.name), email: normalizeOptionalString(input.commitIdentity.email) };
    if (!isCommitIdentity(identity)) throw new UserFacingError('Enter a name and an email address that Git can record.');
    patch.commitIdentity = identity;
  }
  if ('selectedRepositoryId' in input) {
    patch.selectedRepositoryId = normalizeOptionalString(input.selectedRepositoryId) ?? null;
  }
  return normalizeAppSettings({
    ...current,
    ...patch
  });
}

function normalizeTheme(value: unknown): TaskManagerThemePreference {
  if (value !== 'light' && value !== 'dark' && value !== 'device') {
    throw new Error('Theme must be light, dark, or device.');
  }
  return value;
}

function normalizeThemePreset(value: unknown): TaskManagerThemePreset {
  if (!isTaskManagerThemePreset(value)) {
    throw new Error('Theme preset is not supported.');
  }
  return value;
}

function normalizeExternalExecutables(value: unknown): ExternalExecutablePathSettings {
  if (!isRecord(value)) {
    throw new Error('External executable settings are invalid.');
  }
  return {
    gitExecutablePath: normalizeExecutablePath(value.gitExecutablePath)
  };
}

function normalizeRuntimeExecutablePaths(
  value: unknown
): TaskManagerAppSettings['runtimeExecutablePaths'] {
  if (!isRecord(value)) {
    throw new Error('Runtime executable settings are invalid.');
  }
  return Object.fromEntries(
    Object.entries(value).map(([runtimeId, executable]) => [
      requireString(runtimeId, 'Runtime id'),
      normalizeExecutablePath(executable)
    ])
  );
}

function normalizeRuntimeIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error('disabledRuntimeIds must be an array.');
  }
  return [...new Set(value.map((runtimeId) => requireString(runtimeId, 'Runtime id')))];
}

function normalizeExecutablePath(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Executable paths must be strings or null.');
  }
  return normalizeOptionalString(value) ?? null;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error('Setting values must be strings or null.');
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function requireString(value: unknown, name: string): string {
  const normalized = normalizeOptionalString(value);
  if (!normalized) throw new Error(`${name} must be a non-empty string.`);
  return normalized;
}

function validateDiscourseDefaults(value: unknown): void {
  const profiles = ['builtin.lead', 'builtin.skeptic', 'builtin.verifier'];
  if (!isRecord(value) || Object.keys(value).some((key) => !['policy', 'agents', 'responderProfileIds'].includes(key)) ||
      !['NONE', 'CHAT'].includes(String(value.policy)) ||
      !Array.isArray(value.agents) || value.agents.length > 3 ||
      !Array.isArray(value.responderProfileIds) || value.responderProfileIds.length > 3 ||
      new Set(value.responderProfileIds).size !== value.responderProfileIds.length ||
      value.responderProfileIds.some((id) => !profiles.includes(String(id))) ||
      value.agents.some((selection) => !isRecord(selection) ||
        Object.keys(selection).some((key) => !['agentProfileId', 'runtimeId', 'modelId', 'reasoningEffort'].includes(key)) ||
        !profiles.includes(String(selection.agentProfileId)) ||
        ![selection.runtimeId, selection.modelId, selection.reasoningEffort].every(isCanonicalOptionalString)) ||
      new Set(value.agents.map((selection) => selection.agentProfileId)).size !== value.agents.length) {
    throw new Error('Discourse defaults are invalid.');
  }
}

function isAgentCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CONCURRENT_AGENTS;
}

function requireBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name} must be a boolean.`);
  return value;
}

function isCurrentAppSettingsRecord(
  record: Record<string, unknown>
): record is Record<string, unknown> & TaskManagerAppSettings {
  const allowedKeys = new Set([
    'schemaVersion',
    'agentProfiles',
    'discourseDefaults',
    'theme',
    'themePreset',
    'autoInstallUpdatesOnQuit',
    'concurrentAgents',
    'agentsUseChats',
    'chatNotifications',
    'firstLaunchSetupCompleted',
    'disabledRuntimeIds',
    'defaultRuntimeId',
    'defaultModel',
    'defaultModelProvider',
    'defaultReasoningEffort',
    'promptRefinementModel',
    'promptRefinementRuntimeId',
    'promptRefinementModelProvider',
    'previewRecipeGenerationModel',
    'previewRecipeGenerationRuntimeId',
    'previewRecipeGenerationModelProvider',
    'reviewModel',
    'reviewRuntimeId',
    'reviewModelProvider',
    'reviewReasoningEffort',
    'sideQuestionModel',
    'sideQuestionRuntimeId',
    'sideQuestionModelProvider',
    'sideQuestionReasoningEffort',
    'externalExecutables',
    'runtimeExecutablePaths',
    'runtimeOptions',
    'commitIdentity',
    'selectedRepositoryId'
  ]);
  const optionalStrings = [
    record.defaultModel,
    record.defaultModelProvider,
    record.defaultReasoningEffort,
    record.promptRefinementModel,
    record.promptRefinementRuntimeId,
    record.promptRefinementModelProvider,
    record.previewRecipeGenerationModel,
    record.previewRecipeGenerationRuntimeId,
    record.previewRecipeGenerationModelProvider,
    record.reviewModel,
    record.reviewRuntimeId,
    record.reviewModelProvider,
    record.reviewReasoningEffort,
    record.sideQuestionModel,
    record.sideQuestionRuntimeId,
    record.sideQuestionModelProvider,
    record.sideQuestionReasoningEffort
  ];
  const executables = record.externalExecutables;
  const runtimeExecutablePaths = record.runtimeExecutablePaths;
  return (
    Object.keys(record).every((key) => allowedKeys.has(key)) &&
    (record.theme === 'light' || record.theme === 'dark' || record.theme === 'device') &&
    isTaskManagerThemePreset(record.themePreset) &&
    typeof record.autoInstallUpdatesOnQuit === 'boolean' &&
    isAgentCount(record.concurrentAgents) &&
    typeof record.agentsUseChats === 'boolean' &&
    typeof record.chatNotifications === 'boolean' &&
    typeof record.firstLaunchSetupCompleted === 'boolean' &&
    Array.isArray(record.agentProfiles) &&
    Array.isArray(record.disabledRuntimeIds) &&
    record.disabledRuntimeIds.every(isCanonicalRequiredString) &&
    new Set(record.disabledRuntimeIds).size === record.disabledRuntimeIds.length &&
    isCanonicalRequiredString(record.defaultRuntimeId) &&
    optionalStrings.every(isCanonicalOptionalString) &&
    isRecord(executables) &&
    Object.keys(executables).length === 1 &&
    isCanonicalNullableString(executables.gitExecutablePath) &&
    isRecord(runtimeExecutablePaths) &&
    Object.entries(runtimeExecutablePaths).every(
      ([runtimeId, executable]) =>
        isCanonicalRequiredString(runtimeId) && isCanonicalNullableString(executable)
    ) &&
    isRuntimeOptions(record.runtimeOptions) &&
    (record.commitIdentity === undefined || isCommitIdentity(record.commitIdentity)) &&
    isCanonicalNullableString(record.selectedRepositoryId)
  );
}

/** Options by agent, each a text value by option id; what an agent declares is checked as it is set. */
function isRuntimeOptions(value: unknown): value is TaskManagerAppSettings['runtimeOptions'] {
  return isRecord(value) && Object.entries(value).every(([runtimeId, options]) =>
    isCanonicalRequiredString(runtimeId) && isRecord(options) &&
    Object.entries(options).every(([id, option]) => isCanonicalRequiredString(id) && isCanonicalRequiredString(option)));
}

/** A name and an address as Git records them on a commit: `Name <address>`, on one line. */
function isCommitIdentity(value: unknown): value is GitIdentity {
  return isRecord(value) && Object.keys(value).length === 2 &&
    typeof value.name === 'string' && /^(?=.*[\p{L}\p{N}])[^<>\p{Cc}]+$/u.test(value.name) &&
    typeof value.email === 'string' && /^[^\s<>@]+@[^\s<>@]+$/u.test(value.email);
}

function isCanonicalRequiredString(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function isCanonicalOptionalString(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.length > 0 && value.trim() === value);
}

function isCanonicalNullableString(value: unknown): boolean {
  return value === null || (typeof value === 'string' && value.length > 0 && value.trim() === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneSettings(settings: TaskManagerAppSettings): TaskManagerAppSettings {
  return structuredClone(settings);
}

function saveProfile(current: TaskManagerAppSettings, input: SaveAgentProfileRequest): TaskManagerAppSettings {
  const profile = { ...input, id: input.id ?? randomUUID() };
  validateAgentProfile(profile);
  if (input.id && !current.agentProfiles.some((candidate) => candidate.id === input.id)) {
    throw new UserFacingError('Agent profile is no longer in the library.');
  }
  const agentProfiles = input.id
    ? current.agentProfiles.map((candidate) => candidate.id === input.id ? profile : candidate)
    : [...current.agentProfiles, profile];
  return normalizeAppSettings({ ...current, agentProfiles });
}

function deleteProfile(current: TaskManagerAppSettings, profileId: string): TaskManagerAppSettings {
  if (typeof profileId !== 'string' || !current.agentProfiles.some((profile) => profile.id === profileId)) {
    throw new Error('Agent profile is no longer in the library.');
  }
  return normalizeAppSettings({
    ...current,
    agentProfiles: current.agentProfiles.filter((profile) => profile.id !== profileId)
  });
}
