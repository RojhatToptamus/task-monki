import { updateAgentWords, type AgentRuntimeDescriptor } from '../../shared/agent';

/** An agent older than Task Monki runs. No turn starts on it, and its one sentence names the update. */
export class AgentTooOldError extends Error {
  override readonly name = 'AgentTooOldError';
  /** A connection's error code. */
  readonly code = 'RUNTIME_TOO_OLD';
  constructor(agent: AgentRuntimeDescriptor, readonly foundVersion: string) {
    super(`${updateAgentWords(agent)}.`);
  }
}

/** An agent that this computer still has to download, where none of the person's own runs. */
export class AgentNotDownloadedError extends Error {
  override readonly name = 'AgentNotDownloadedError';
  constructor(agent: AgentRuntimeDescriptor) {
    super(`${agent.displayName} is not downloaded yet.`);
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
