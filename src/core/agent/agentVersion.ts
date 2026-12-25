import { consentRequiredWords, notDownloadedAgentWords, unsupportedAgentWords, type AgentRuntimeDescriptor } from '../../shared/agent';
import { UserFacingError } from '../../shared/userFacingError';

/** The executable a person named for an agent is older than Task Monki runs. No turn starts on it. */
export class AgentTooOldError extends UserFacingError {
  override readonly name = 'AgentTooOldError';
  /** A connection's error code. */
  readonly code = 'RUNTIME_TOO_OLD';
  constructor(agent: AgentRuntimeDescriptor, readonly foundVersion: string) {
    super(unsupportedAgentWords(agent.displayName, 'older'));
  }
}

/** An agent that this computer still has to download, where none of the person's own runs. */
export class AgentNotDownloadedError extends UserFacingError {
  override readonly name = 'AgentNotDownloadedError';
  /** `ownVersion`: the person's own, which is too old to run. */
  constructor(agent: AgentRuntimeDescriptor, readonly ownVersion?: string) {
    super(notDownloadedAgentWords(agent.displayName, ownVersion));
  }
}

/** An agent that needs the person's consent before its first process: nothing of it starts. */
export class AgentConsentRequiredError extends UserFacingError {
  override readonly name = 'AgentConsentRequiredError';
  constructor(agent: AgentRuntimeDescriptor) {
    super(consentRequiredWords(agent.displayName));
  }
}

/** Compares two versions by their numbers; a prerelease comes before its release. */
export function compareAgentVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (const index of [0, 1, 2] as const) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  return Number(b.prerelease) - Number(a.prerelease);
}

function parseVersion(version: string): { numbers: [number, number, number]; prerelease: boolean } {
  const match = /^(\d+)\.(\d+)\.(\d+)(-)?/u.exec(version);
  if (!match) throw new Error(`"${version}" is not a version.`);
  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] !== undefined };
}
