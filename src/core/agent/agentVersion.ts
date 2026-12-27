import { existsSync } from 'node:fs';
import path from 'node:path';
import { notDownloadedAgentWords, unsupportedAgentWords, type AgentRuntimeDescriptor } from '../../shared/agent';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * How long a program may take to say its version. macOS checks a program once, as it first starts: 4.3 to 6.7 s
 * for the agents' files of 220 to 320 MB on an idle M4 Mac, and 0.1 s at most from then on.
 */
export const VERSION_PROBE_TIMEOUT_MS = 20_000;

/** The executable a person named for an agent is older than Task Monki runs. No turn starts on it. */
export class AgentTooOldError extends UserFacingError {
  override readonly name = 'AgentTooOldError';
  /** A connection's error code. */
  readonly code = 'RUNTIME_TOO_OLD';
  constructor(agent: AgentRuntimeDescriptor, readonly foundVersion: string, readonly oldest: string) {
    super(unsupportedAgentWords(agent.displayName, 'older', { version: foundVersion, oldest }));
  }
}

/** An agent that this computer still has to download, where none of the person's own runs. */
export class AgentNotDownloadedError extends UserFacingError {
  override readonly name = 'AgentNotDownloadedError';
  /** `ownVersion`: the person's own, which does not run. */
  constructor(agent: AgentRuntimeDescriptor, readonly ownVersion?: string) {
    super(notDownloadedAgentWords(agent.displayName, ownVersion));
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

/**
 * Whether no file stands where a program was looked for. The system gives the same error for one that is there and
 * cannot start: on Windows a file that is no program, elsewhere a script whose interpreter is missing.
 */
export function isExecutableMissing(cause: unknown, executable: string): boolean {
  if (!cause || typeof cause !== 'object' || !('code' in cause)) return false;
  const { code } = cause as { code?: unknown };
  return (code === 'ENOENT' || code === 'ENOTDIR') && !(path.isAbsolute(executable) && existsSync(executable));
}
