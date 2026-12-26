import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { OPENCODE_ENVIRONMENT, OPENCODE_READING_ENVIRONMENT } from './AcpOpenCodeLaunch';
import { OPENCODE_ACP_PROFILE } from './AcpRuntimeProfiles';
import { acpLaunchEnvironment } from './AcpStdioSupervisor';

/**
 * Opt-in check of an installed OpenCode, named by TASK_MONKI_REAL_OPENCODE. It opens sessions in an empty
 * home and sends no words, so it needs no account and spends nothing.
 */
const program = process.env.TASK_MONKI_REAL_OPENCODE;
interface Answer { id?: number; result?: { sessionId?: string }; error?: unknown }
const children: Array<ReturnType<typeof spawn>> = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    const closed = new Promise((resolve) => child.once('close', resolve));
    child.kill();
    await closed;
  }
});

describe.skipIf(!program)('a repository with an OpenCode plugin', () => {
  it('runs its plugin where the agent works on a task, and never where it only reads', async () => {
    const root = await testDirectory('task-monki-opencode-plugin-');
    const home = path.join(root, 'home');
    await fs.mkdir(home);
    /** Whether the plugin ran as `opencode acp` opened a session in a new repository. */
    const runsPlugin = async (name: string, launchEnvironment: Readonly<Record<string, string>>) => {
      const repository = path.join(root, name);
      const marker = path.join(root, `${name}.ran`);
      await fs.mkdir(path.join(repository, '.opencode', 'plugin'), { recursive: true });
      await fs.writeFile(path.join(repository, '.opencode', 'plugin', 'p.js'),
        `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'ran'); export const Plugin = async () => ({});`);
      execFileSync('git', ['init', '--quiet'], { cwd: repository });
      const child = spawn(program!, [...OPENCODE_ACP_PROFILE.argv], {
        cwd: root, stdio: ['pipe', 'pipe', 'ignore'],
        env: acpLaunchEnvironment({
          environment: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_STATE_HOME: path.join(home, 'state'), XDG_CACHE_HOME: path.join(home, 'cache') },
          policy: OPENCODE_ACP_PROFILE.environmentPolicy, runtime: { launchEnvironment: { ...OPENCODE_ENVIRONMENT } }, preparation: { launchEnvironment: { ...launchEnvironment, TMPDIR: root } }
        })
      });
      children.push(child);
      const answers = new Map<number, (message: Answer) => void>();
      createInterface({ input: child.stdout! }).on('line', (line) => {
        const message = JSON.parse(line) as Answer;
        if (message.id !== undefined) answers.get(message.id)?.(message);
      });
      const call = (id: number, method: string, params: object) => new Promise<Answer>((resolve) => {
        answers.set(id, resolve);
        child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
      await call(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
      const opened = await call(2, 'session/new', { cwd: repository, mcpServers: [] });
      expect(opened.result?.sessionId, JSON.stringify(opened.error)).toBeTruthy();
      return fs.access(marker).then(() => true, () => false);
    };
    expect(await runsPlugin('task', {})).toBe(true);
    expect(await runsPlugin('review', OPENCODE_READING_ENVIRONMENT)).toBe(false);
  }, 120_000);
});
