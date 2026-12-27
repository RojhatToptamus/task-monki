import os from 'node:os';
import { execFileOwnedPortable } from './ownedProcess';

const SHELL_TIME_MS = 10_000;
const PATH_MARK = '@@path@@';

/**
 * The PATH that the person's programs have in a terminal, as the files of their login shell make it; this process's own
 * where the shell does not say it in time. Windows has no such shell.
 */
export async function loginShellPath(
  log: (message: string, error: unknown) => void, { shell = os.userInfo().shell, timeout = SHELL_TIME_MS }: { shell?: string | null; timeout?: number } = {}
): Promise<string> {
  const own = process.env.PATH ?? '';
  if (!shell) return own;
  // `sh` says it, since each shell writes a list of folders in its own way.
  const say = `/bin/sh -c 'printf "%s" "${PATH_MARK}$PATH${PATH_MARK}"'`;
  try {
    const { stdout } = await execFileOwnedPortable(shell, ['-ilc', say], { timeout });
    // A shell's own files can print anything around it.
    return stdout.split(PATH_MARK)[1] || own;
  } catch (error) {
    log('The login shell did not say where programs are.', error);
    return own;
  }
}
