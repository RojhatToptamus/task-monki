import type { GitHostCondition } from '../../shared/gitHost';
import type { RemoteWorkUnavailable, RemoteWorkUnavailableCode } from '../../shared/remoteWork';
import { GitHostTokenRefusedError } from '../githost/GitHostLender';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * A remote read or write that failed for a reason the person can act on.
 * `refused`: the host refused the call with this status, and its adapter read this condition in the answer.
 */
export class RemoteWorkError extends UserFacingError {
  readonly code: RemoteWorkUnavailableCode;

  constructor(code: RemoteWorkUnavailableCode, message: string, readonly refused?: { status: number; condition: GitHostCondition }) {
    super(message);
    this.name = 'RemoteWorkError';
    this.code = code;
  }
}

/**
 * The refusal a failed Git host call names, if it names one: an API call's status and its adapter's
 * condition, or Git's own refusal of a loan's token (`GitHostTokenRefusedError`). Only these typed
 * errors say so; no message is read for it.
 */
export function gitHostRefusalOf(error: unknown): { status: number; condition: GitHostCondition } | undefined {
  return error instanceof RemoteWorkError || error instanceof GitHostTokenRefusedError ? error.refused : undefined;
}

/** What a failed remote read or write tells the person, without credentials. */
export function remoteWorkMessage(error: unknown): string {
  return error instanceof RemoteWorkError ? error.message : safeCliMessage(error);
}

export function remoteWorkUnavailable(error: unknown): RemoteWorkUnavailable {
  return error instanceof RemoteWorkError
    ? { code: error.code, message: error.message }
    : { code: 'FAILED', message: safeCliMessage(error) };
}

interface CliFailure {
  code?: number | string;
  stderr?: string | Buffer;
  message?: string;
}

/** The first useful line of a CLI failure, without credentials. */
export function safeCliMessage(error: unknown, fallback = 'The request failed.'): string {
  const failure = (error && typeof error === 'object' ? error : {}) as CliFailure;
  const text = [asText(failure.stderr), failure.message ?? '']
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('Command failed with exit code'));
  return text ? redactCredentialText(text).slice(0, 500) : fallback;
}

export function cliExitCode(error: unknown): number | undefined {
  const code = (error && typeof error === 'object' ? (error as CliFailure).code : undefined);
  return typeof code === 'number' ? code : typeof code === 'string' && /^\d+$/u.test(code) ? Number(code) : undefined;
}

function asText(value: string | Buffer | undefined): string {
  return typeof value === 'string' ? value : value?.toString('utf8') ?? '';
}
