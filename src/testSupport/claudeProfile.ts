import { CLAUDE_AGENT_ACP_PROFILE, type AcpRuntimeProfile } from '../core/agent/acp/AcpRuntimeProfiles';

/** Claude with each of its ways, on every system the tests run on: the app offers no key on Linux. */
export const CLAUDE_WITH_EVERY_WAY: AcpRuntimeProfile = {
  ...CLAUDE_AGENT_ACP_PROFILE,
  descriptor: {
    ...CLAUDE_AGENT_ACP_PROFILE.descriptor,
    ways: [{ kind: 'claude-plan', way: 'PLAN', signIn: ['BROWSER'] }, { kind: 'anthropic-key', way: 'KEY' }, { kind: 'system', way: 'OWN_LOGIN' }]
  }
};
