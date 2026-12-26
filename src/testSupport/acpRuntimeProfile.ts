import {
  NETWORK_ENVIRONMENT_KEYS,
  NETWORK_SENSITIVE_ENVIRONMENT_KEYS,
  USER_CONFIG_ENVIRONMENT_KEYS
} from '../core/agent/ProviderEnvironmentPolicy';
import { GROK_ACP_PROFILE, type AcpRuntimeProfile } from '../core/agent/acp/AcpRuntimeProfiles';

/** Generic ACP profile used only by protocol/runtime tests. */
export const TEST_ACP_PROFILE: AcpRuntimeProfile = {
  descriptor: {
    id: 'test-acp',
    displayName: 'Test ACP Agent',
    kind: 'ACP_AGENT',
    transport: 'STDIO',
    lifecycleScope: 'APPLICATION',
    startupPolicy: 'ON_DEMAND',
    ways: [{ kind: 'system', way: 'OWN_LOGIN' }]
  },
  executableEnvironmentKey: 'TASK_MONKI_TEST_ACP_BIN',
  executableCandidates: ['test-acp'],
  argv: ['--acp'],
  versionArgv: ['--version'],
  launchContractProbe: {
    argv: ['--help'],
    description: 'Test ACP launch contract',
    requiredOutput: [
      { pattern: /\bUsage:\s+test-acp(?:\s|$)/iu, description: 'test ACP identity' },
      { pattern: /--acp\b/iu, description: 'the --acp launch option' }
    ]
  },
  defaultModelProvider: 'test-provider',
  defaultModel: 'default',
  namesClientTool: GROK_ACP_PROFILE.namesClientTool!,
  environmentPolicy: {
    contractId: 'task-monki/test-acp-environment@v1',
    allowedKeys: [
      'TEST_ACP_API_KEY',
      ...USER_CONFIG_ENVIRONMENT_KEYS,
      ...NETWORK_ENVIRONMENT_KEYS
    ],
    sensitiveKeys: ['TEST_ACP_API_KEY', ...NETWORK_SENSITIVE_ENVIRONMENT_KEYS]
  }
};
