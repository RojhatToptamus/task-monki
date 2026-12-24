import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAUDE_AGENT_ACP_LOADER_NAME } from './AcpConnectionLaunch';

const run = promisify(execFile);
const LOADER = path.join(__dirname, CLAUDE_AGENT_ACP_LOADER_NAME);
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});

describe('the bundled Claude Agent ACP loader', () => {
  // The app's binary runs the adapter as Node only with ELECTRON_RUN_AS_NODE. Were it to reach
  // Claude Code and the commands an agent runs, an Electron app would open there instead of the
  // Node the command meant. The adapter must not read the loader as one of its flags either.
  it('loads the adapter without ELECTRON_RUN_AS_NODE, as itself, with its own flags and the downloaded Agent SDK, and its children never see the variable', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-loader-'));
    directories.push(directory);
    const entry = path.join(directory, 'adapter.mjs');
    const sdk = path.join(directory, 'downloaded', 'sdk.mjs');
    await fs.mkdir(path.dirname(sdk));
    await fs.writeFile(sdk, "export const from = 'the download';");
    await fs.writeFile(entry, [
      "import { from } from '@anthropic-ai/claude-agent-sdk';",
      "import { execFileSync } from 'node:child_process';",
      "const child = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE ?? \"absent\"))'], { encoding: 'utf8' });",
      'process.stdout.write(JSON.stringify({ sdk: from, argv: process.argv.slice(1), own: process.env.ELECTRON_RUN_AS_NODE ?? "absent", child }));'
    ].join('\n'));
    const { stdout } = await run(process.execPath, [LOADER, entry, sdk, '--cli', 'auth', 'status'], {
      env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1' }
    });
    expect(JSON.parse(stdout)).toEqual({ sdk: 'the download', argv: [entry, '--cli', 'auth', 'status'], own: 'absent', child: 'absent' });
  });

  it('refuses a path that is not absolute', async () => {
    await expect(run(process.execPath, [LOADER, 'relative/adapter.mjs', '/sdk.mjs'], { env: { PATH: process.env.PATH } }))
      .rejects.toMatchObject({ code: 64 });
  });
});
