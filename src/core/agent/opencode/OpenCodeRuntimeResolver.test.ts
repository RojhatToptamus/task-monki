import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeNodeExecutable } from '../../../testSupport/fakeExecutable';
import { testDirectory } from '../../../testSupport/testDirectory';
import { resolveOpenCodeRuntime } from './OpenCodeRuntimeResolver';

describe('OpenCodeRuntimeResolver', () => {
  it('accepts any newer OpenCode with the serve contract, on an environment without another agent\'s', async () => {
    const directory = await testDirectory('task-monki-opencode-resolver-');
    const executable = await openCode(directory, '2.0.0');

    const resolved = await resolveOpenCodeRuntime({
      executable,
      cwd: directory,
      environment: {
        PATH: process.env.PATH,
        CODEX_HOME: '/must-not-pass/codex-home'
      }
    });

    expect(resolved).toEqual(
      expect.objectContaining({ executable, version: '2.0.0', source: 'config' })
    );
    expect(resolved.diagnostics.selectedLaunchArgv).toEqual([
      'serve',
      '--hostname',
      '127.0.0.1',
      '--port',
      '<allocated-loopback-port>'
    ]);
    expect(resolved.diagnostics.requiredCapabilities).toContain('GET /event (SSE)');
    expect(resolved.diagnostics.requiredCapabilities).toContain('POST /session/{id}/fork');
    expect(resolved.diagnostics.requiredCapabilities).toContain('DELETE /session/{id}');
  });

  it('runs the downloaded OpenCode only where none on this computer is new enough', async () => {
    const directory = await testDirectory('task-monki-opencode-download-');
    const [old, own, downloaded] = await Promise.all([openCode(path.join(directory, 'old'), '1.0.0'), openCode(path.join(directory, 'own'), '99.0.0'), openCode(path.join(directory, 'download'), '99.0.0')]);
    const on = (...found: string[]) => resolveOpenCodeRuntime({
      cwd: directory, downloadedExecutable: () => downloaded,
      // The fake runs on this Node, which its launcher names by its path.
      environment: { PATH: found.map((file) => path.dirname(file)).join(path.delimiter), PATHEXT: process.env.PATHEXT, SystemRoot: process.env.SystemRoot }
    });
    await expect(on(old)).resolves.toMatchObject({ executable: downloaded, source: 'download' });
    await expect(on(old, own)).resolves.toMatchObject({ version: '99.0.0', source: 'path' });
  });
});

/** An OpenCode with the serve contract, which another agent's environment must not reach. */
function openCode(directory: string, version: string): Promise<string> {
  return writeNodeExecutable(
    directory,
    'opencode',
    [
      'if (process.env.CODEX_HOME !== undefined) process.exit(12);',
      `if (process.argv.length === 3 && process.argv.includes("--version")) { console.error(${JSON.stringify(version)}); process.exit(0); }`,
      'if (process.argv.includes("--help")) {',
      '  console.error(`opencode serve',
      '',
      'starts a headless opencode server',
      '',
      'Options:',
      '  -h, --help       show help',
      '      --port       port to listen on [number] [default: 0]',
      '      --hostname   hostname to listen on [string] [default: "127.0.0.1"]`);',
      '  process.exit(0);',
      '}',
      'process.exit(2);'
    ].join('\n')
  );
}
