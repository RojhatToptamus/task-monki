import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDesktopCliPath } from './desktopCliPath';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('buildDesktopCliPath', () => {
  it('adds common macOS user CLI locations for Finder-launched apps', async () => {
    const homeDir = await temporaryHome();
    await Promise.all([
      fs.mkdir(path.join(homeDir, '.nvm', 'versions', 'node', 'v20.19.5', 'bin'), {
        recursive: true
      }),
      fs.mkdir(path.join(homeDir, '.nvm', 'versions', 'node', 'v22.23.1', 'bin'), {
        recursive: true
      }),
      fs.mkdir(path.join(homeDir, '.nvm', 'versions', 'node', 'current', 'bin'), {
        recursive: true
      })
    ]);

    const entries = buildDesktopCliPath({
      platform: 'darwin',
      environment: { HOME: homeDir, PATH: ['/usr/bin', path.join(homeDir, '.local', 'bin')].join(path.delimiter) }
    }).split(path.delimiter);

    expect(entries).toEqual([
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.opencode', 'bin'),
      path.join(homeDir, '.nvm', 'versions', 'node', 'v22.23.1', 'bin'),
      path.join(homeDir, '.nvm', 'versions', 'node', 'v20.19.5', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ]);
  });

  it('keeps non-macOS path construction unchanged', () => {
    const existingPath = ['/custom/bin', '/usr/bin'].join(path.delimiter);

    expect(
      buildDesktopCliPath({
        platform: 'linux',
        environment: { HOME: '/home/example', PATH: existingPath }
      })
    ).toBe(['/usr/local/bin', '/usr/bin', '/bin', '/custom/bin'].join(path.delimiter));
  });

  // Electron's home path is the account's, whatever HOME says. Taken from it, the CLI folders would
  // let a launch with a scratch HOME and a PATH of stand-ins run the account's own provider CLIs
  // from its ~/.local/bin.
  it('takes the user\'s CLI folders from the HOME it was given, and keeps the PATH it was given', async () => {
    const scratch = await temporaryHome();
    const standIns = path.join(scratch, 'stand-ins');
    const account = os.userInfo().homedir;

    const entries = buildDesktopCliPath({
      platform: 'darwin',
      environment: { HOME: scratch, PATH: [standIns, '/usr/bin'].join(path.delimiter) }
    }).split(path.delimiter);

    expect(entries.slice(0, 2)).toEqual([path.join(scratch, '.local', 'bin'), path.join(scratch, '.opencode', 'bin')]);
    expect(entries).toContain(standIns);
    expect(entries.filter((entry) => entry === account || entry.startsWith(`${account}${path.sep}`))).toEqual([]);
    // Without a HOME, no one's.
    expect(buildDesktopCliPath({ platform: 'darwin', environment: { PATH: standIns } }).split(path.delimiter)[0]).toBe('/opt/homebrew/bin');
  });
});

async function temporaryHome(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-cli-path-'));
  temporaryDirectories.push(directory);
  return directory;
}
