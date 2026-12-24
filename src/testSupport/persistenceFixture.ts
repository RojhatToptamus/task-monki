import { onTestFinished } from 'vitest';
import { testServiceExecutables } from './serviceExecutables';
import {
  ApplicationPersistence,
  type OpenApplicationPersistenceOptions
} from '../core/storage/sqlite/ApplicationPersistence';

export async function openTestPersistence(
  profileRoot: string,
  options: Omit<OpenApplicationPersistenceOptions, 'profileRoot' | 'appVersion'> = {}
): Promise<ApplicationPersistence> {
  const persistence = await ApplicationPersistence.open({
    profileRoot,
    appVersion: 'test-1.0.0',
    ...options
  });
  onTestFinished(() => persistence.close());
  return persistence;
}

export function taskManagerPersistenceOptions(
  persistence: ApplicationPersistence
) {
  return {
    appSettingsStore: persistence.settings,
    agentRuntimeStore: persistence.agentRuntime,
    taskRuntimeAccess: persistence.taskRuntime,
    connectionStore: persistence.connections,
    ...testServiceExecutables()
  };
}
