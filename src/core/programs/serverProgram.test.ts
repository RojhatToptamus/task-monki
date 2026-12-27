import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildServerProgram } from '../../testSupport/serverProgram';
import { testDirectory } from '../../testSupport/testDirectory';
import type { ProgramList } from './ProgramDownloads';
import { ServerProgram } from './serverProgram';

/** A maker's archive with one folder and these files. */
async function made(folder: string, files: Record<string, string>): Promise<Buffer> {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(folder, 'package', name)), { recursive: true });
    await fs.writeFile(path.join(folder, 'package', name), content, { mode: 0o755 });
  }
  execFileSync('tar', ['-czf', 'made.tgz', 'package'], { cwd: folder });
  return fs.readFile(path.join(folder, 'made.tgz'));
}

it.skipIf(process.platform === 'win32')('builds a program that runs where it is unpacked, from the app\'s files and what its makers published', async () => {
  const folder = await testDirectory('task-monki-server-program-');
  const root = path.join(folder, 'programs');
  const node = await made(path.join(folder, 'node'), { 'bin/node': `#!/bin/sh\nexec ${process.execPath} "$@"\n`, 'include/node.h': 'not needed' });
  const koffi = await made(path.join(folder, 'koffi'), { 'package.json': '{"name":"@koromix/koffi-linux-x64"}', 'linux_x64/koffi.node': 'native' });
  const file = (bytes: Buffer, url: string, entry: string) => ({ version: '1.0.0', files: { any: { url, entry, integrity: `sha256-${createHash('sha256').update(bytes).digest('base64')}`, size: bytes.length, unpackedSize: 10 } } });
  const served = new Map([['https://node.test/node.tgz', node], ['https://koffi.test/koffi.tgz', koffi]]);
  const checkout = buildServerProgram();
  try {
    const app = path.join(checkout.folder, 'app');
    await fs.writeFile(path.join(app, 'dist-electron/claude-agent-acp.mjs'), '');
    const program = new ServerProgram({ isPackaged: false, resourcesPath: '', appPath: app }, {
      root, fetch: async (url) => new Response(new Uint8Array(served.get(String(url))!)),
      list: { 'node-linux-x64': file(node, 'https://node.test/node.tgz', 'bin/node'), 'koffi-linux-x64': file(koffi, 'https://koffi.test/koffi.tgz', 'package.json') } as Partial<ProgramList> as ProgramList
    });

    const archive = await program.build('linux-x64');
    const server = path.join(folder, 'server');
    await fs.mkdir(server);
    execFileSync('tar', ['xzf', archive, '-C', server]);

    expect((await fs.readdir(server)).sort()).toEqual(['app', 'node']);
    expect(await fs.readFile(path.join(server, 'app/node_modules/@koromix/koffi-linux-x64/linux_x64/koffi.node'), 'utf8')).toBe('native');
    const files = (await fs.readdir(server, { recursive: true })).join('\n');
    expect(files).not.toMatch(/\.map$|\.d\.ts$|include\/node\.h|dist-electron\/electron/mu);
    // Every file that the host names is there: it starts, with its packages, and ends. Its native library is this computer's.
    const native = `node_modules/@koromix/koffi-${process.platform}-${process.arch}`;
    await fs.rm(path.join(server, 'app', native), { recursive: true, force: true });
    await fs.symlink(path.resolve(native), path.join(server, 'app', native));
    const relay = path.join(server, 'app/dist-electron/host/server/relay.js');
    const data = await fs.mkdtemp('/tmp/tm-program-');
    try {
      const run = (...question: string[]) => spawnSync(path.join(server, 'node'), [relay, data, ...question], { encoding: 'utf8', input: '', env: { ...process.env, HOME: folder } }).stdout.trim();
      expect(run()).toMatch(/^@@task-monki \{"version":"\d+\.\d+\.\d+"\}/u);
      expect(run('stop')).toBe('@@task-monki {"stopping":true}');
    } finally {
      await fs.rm(data, { recursive: true, force: true });
    }
  } finally {
    checkout.remove();
  }
}, 30_000);
