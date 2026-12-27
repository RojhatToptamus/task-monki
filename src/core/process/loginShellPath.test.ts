import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { loginShellPath } from './loginShellPath';

afterEach(() => vi.unstubAllEnvs());
const skipped = process.platform === 'win32';

/** The person's home, whose shell reads these lines as a terminal begins. */
async function homeWith(lines: string): Promise<string> {
  const home = await testDirectory('login-shell-');
  await fs.writeFile(path.join(home, '.bash_profile'), lines);
  vi.stubEnv('HOME', home);
  vi.stubEnv('PATH', '/usr/bin:/bin');
  return home;
}

it.skipIf(skipped)('has the folders that the shell\'s files add, whatever they print', async () => {
  const home = await homeWith('echo "Welcome back"\nexport PATH="$HOME/my tools:$PATH"\nprintf "no line end"\n');
  const log = vi.fn();
  expect((await loginShellPath(log, { shell: '/bin/bash' })).split(':')).toContain(path.join(home, 'my tools'));
  expect(log).not.toHaveBeenCalled();
});

it.skipIf(skipped)('is the app\'s own where the shell hangs, fails or is not there, and says so', async () => {
  const log = vi.fn();
  await homeWith('sleep 60\n');
  expect(await loginShellPath(log, { shell: '/bin/bash', timeout: 300 })).toBe('/usr/bin:/bin');
  await homeWith('exit 3\n');
  expect(await loginShellPath(log, { shell: '/bin/bash' })).toBe('/usr/bin:/bin');
  expect(await loginShellPath(log, { shell: '/no/such/shell' })).toBe('/usr/bin:/bin');
  expect(log).toHaveBeenCalledTimes(3);
  // Windows gives a person no shell.
  expect(await loginShellPath(log, { shell: null })).toBe('/usr/bin:/bin');
  expect(log).toHaveBeenCalledTimes(3);
});
