import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import { isServerStep, stepSubject, WITHOUT_GITHUB } from '../../shared/host/serverSteps';
import { HostRequestError, type HostTransport } from './hostTransports';

/** The server asked for a repository on GitHub without the person's yes. Nothing was done, so the call can go again after it. */
export class GitHubNotAllowedError extends HostRequestError {
  constructor(readonly repository: string, server: string) {
    super(`${server} cannot use ${repository} on GitHub.`, 'GITHUB_NOT_ALLOWED');
  }
}

/**
 * Calls of a server's host. Each that reaches GitHub is a step that main opens before it and ends after it. What
 * reads a new task's bases goes on without one, on what the server holds.
 */
export function callWithSteps(transport: Pick<HostTransport, 'call'>, { name, gitHub }: NonNullable<TaskMonkiDesktopBridge['server']>): HostTransport['call'] {
  return async (op, input, options) => {
    if (!isServerStep(op)) return transport.call(op, input);
    const needed = !WITHOUT_GITHUB.has(op);
    const step = await gitHub.begin(op, stepSubject(input)).catch((error: unknown) => {
      if (needed) throw error;
    });
    if (step === undefined) return transport.call(op, input);
    const cancel = () => void gitHub.end(step, false);
    options?.signal?.addEventListener('abort', cancel, { once: true });
    try {
      const value = await transport.call(op, input);
      await gitHub.end(step, true);
      return value;
    } catch (error) {
      const { wanted } = await gitHub.end(step, false);
      throw wanted && needed ? new GitHubNotAllowedError(wanted, name) : error;
    } finally {
      options?.signal?.removeEventListener('abort', cancel);
    }
  };
}
