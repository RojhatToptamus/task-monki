import { unsupportedAgentWords, type AgentRuntimeDescriptor, type AgentWay } from '../../shared/agent';
import type { ConnectionErrorCode, OwnInstall } from '../../shared/connections';
import { downloadWords, type ProgramDownload } from '../../shared/programs';

/** A connection's error, in fixed words. */
export function connectionErrorWords(code: ConnectionErrorCode, agent: Pick<AgentRuntimeDescriptor, 'displayName'>, own?: Pick<OwnInstall, 'version' | 'oldest'>): string {
  switch (code) {
    case 'SIGN_IN_FAILED':
      return 'Sign-in did not finish.';
    case 'RUNTIME_UNAVAILABLE':
      return `${agent.displayName} could not start.`;
    case 'KEY_REFUSED':
      return 'The key was refused.';
    case 'RUNTIME_TOO_NEW':
      return unsupportedAgentWords(agent.displayName, 'newer');
    case 'RUNTIME_TOO_OLD':
      return unsupportedAgentWords(agent.displayName, 'older', own);
    case 'KEYCHAIN_UNAVAILABLE':
      return 'This computer has no keychain to keep the key in.';
  }
}

/** A turn on a connection whose way its agent no longer offers. */
export const WAY_GONE_WORDS = 'Task Monki no longer offers this way to connect. Choose another in Settings › Agents.';

/** A turn on an agent that this computer still has to download. */
export function notDownloadedWords(agent: string, download: ProgramDownload): string {
  if (download.error) return downloadWords(agent, download);
  return download.percent === undefined ? `${agent} is not downloaded yet. Download it in Settings › Agents.` : `${agent} is still downloading. Try again when it is done.`;
}

/** Nothing can run: no connection is connected, and no system login works. */
export const NOTHING_CONNECTED_WORDS = 'Connect an AI account to start.';

/**
 * Why a turn on a connection that is not connected is refused, in fixed words over the agent's
 * declaration: a plan signs in again, a key is added again, a refused key says so.
 */
export function refusedTurnWords(input: {
  way: AgentWay['way'];
  agent: string;
  billing?: AgentRuntimeDescriptor['billing'];
  errorCode?: ConnectionErrorCode;
}): string {
  if (input.errorCode === 'KEY_REFUSED') return 'The key was refused.';
  switch (input.way) {
    case 'OWN_LOGIN': return `Sign in with your own ${input.agent}, then retry.`;
    case 'KEY': return `Add your ${input.billing?.provider ?? input.agent} key again, then retry.`;
    case 'PLAN': return `Sign in to ${input.billing?.plan ?? input.agent} again, then retry.`;
  }
}
