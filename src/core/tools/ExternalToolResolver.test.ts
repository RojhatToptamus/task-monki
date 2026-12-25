import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { writeNodeExecutable, writeOutputExecutable } from '../../testSupport/fakeExecutable';
import { ExternalToolResolver, resolveConfiguredExecutable } from './ExternalToolResolver';
import type { ExternalExecutablePathSettings } from '../../shared/agent';

const autoSettings: ExternalExecutablePathSettings = {
  gitExecutablePath: null
};

describe('ExternalToolResolver', () => {
  it('auto-detects tools from PATH and reports live versions', async () => {
    const dir = await testDirectory('task-monki-tools-');
    const git = await writeOutputExecutable(dir, 'git', 'git version 9.9.9');
    const resolver = new ExternalToolResolver({
      cwd: dir,
      env: {
        PATH: dir
      }
    });

    const result = await resolver.probe('git', autoSettings);

    expect(result).toMatchObject({
      tool: 'git',
      source: 'auto',
      executable: 'git',
      status: 'ok',
      version: 'git version 9.9.9'
    });
    expect(result.resolvedPath).toBe(await expectedDiscoveredPath(git));
  });

  it('auto-detects tools without discarding the full process environment', async () => {
    const dir = await testDirectory('task-monki-tools-full-env-');
    const git = await writeOutputExecutable(dir, 'git', 'git version full-env');
    const resolver = new ExternalToolResolver({
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}`
      }
    });

    const result = await resolver.probe('git', autoSettings);

    expect(result).toMatchObject({ status: 'ok', version: 'git version full-env' });
    expect(result.resolvedPath).toBe(await expectedDiscoveredPath(git));
  });

  it('uses explicit custom settings paths', async () => {
    const dir = await testDirectory('task-monki-tools-custom-');
    const git = await writeOutputExecutable(dir, 'custom-git', 'git version 1.2.3');
    const resolver = new ExternalToolResolver({ cwd: dir, env: { PATH: '' } });

    const result = await resolver.probe('git', {
      ...autoSettings,
      gitExecutablePath: git
    });

    expect(result).toMatchObject({
      tool: 'git',
      source: 'settings',
      configuredPath: git,
      executable: git,
      resolvedPath: git,
      status: 'ok',
      version: 'git version 1.2.3'
    });
  });

  it('prefers environment overrides over saved settings', () => {
    expect(
      resolveConfiguredExecutable({
        tool: 'git',
        settings: {
          ...autoSettings,
          gitExecutablePath: '/settings/git'
        },
        env: {
          TASK_MANAGER_GIT_PATH: '/env/git'
        }
      })
    ).toEqual({
      executable: '/env/git',
      configuredPath: '/env/git',
      source: 'env'
    });
  });

  it('ignores blank environment overrides', () => {
    expect(
      resolveConfiguredExecutable({
        tool: 'git',
        settings: {
          ...autoSettings,
          gitExecutablePath: '/settings/git'
        },
        env: {
          TASK_MANAGER_GIT_PATH: '   '
        }
      })
    ).toEqual({
      executable: '/settings/git',
      configuredPath: '/settings/git',
      source: 'settings'
    });
  });

  it('does not bypass environment overrides when testing Auto mode', () => {
    expect(
      resolveConfiguredExecutable({
        tool: 'git',
        settings: autoSettings,
        request: {
          tool: 'git',
          executablePath: null
        },
        env: {
          TASK_MANAGER_GIT_PATH: '/env/git'
        }
      })
    ).toEqual({
      executable: '/env/git',
      configuredPath: '/env/git',
      source: 'env'
    });
  });

  it.runIf(process.platform === 'darwin')('takes the Git that Apple\'s missing tools leave behind as none, without running it', async () => {
    const resolver = new ExternalToolResolver({ cwd: os.tmpdir(), env: { PATH: '/usr/bin', DEVELOPER_DIR: '/missing/tools' } });
    expect(await resolver.probe('git', autoSettings)).toMatchObject({ status: 'missing', install: { kind: 'SYSTEM_DIALOG' } });
  });

  it.runIf(process.platform === 'linux')('gives the command of the package manager this computer has for a missing Git', async () => {
    const dir = await testDirectory('task-monki-tools-manager-');
    await writeOutputExecutable(dir, 'dnf', 'dnf');
    const resolver = new ExternalToolResolver({ cwd: dir, env: { PATH: dir } });
    expect(await resolver.probe('git', autoSettings)).toMatchObject({ status: 'missing', install: { kind: 'PAGE', command: 'sudo dnf install -y git' } });
  });

  it('tells an executable that is not there from one that fails, without throwing', async () => {
    const resolver = new ExternalToolResolver({ cwd: os.tmpdir(), env: { PATH: '' } });
    const missing = await resolver.probe('git', { ...autoSettings, gitExecutablePath: '/missing/git' });
    expect(missing.status).toBe('missing');
    expect(missing.error).toBe('/missing/git was not found.');

    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-tool-'));
    const failing = await writeNodeExecutable(folder, 'git', 'process.exit(3);\n');
    try {
      const failed = await resolver.probe('git', { ...autoSettings, gitExecutablePath: failing });
      expect(failed.status).toBe('error');
      expect(failed.version).toBeNull();
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

async function expectedDiscoveredPath(candidate: string): Promise<string> {
  return process.platform === 'win32' ? fs.realpath(candidate) : candidate;
}
