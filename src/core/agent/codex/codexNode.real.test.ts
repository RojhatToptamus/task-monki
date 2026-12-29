import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { codexNode } from './codexNode';
import { codexPermissionProfileConfig } from './CodexPermissionProfile';

/**
 * What Codex's own sandbox makes of it. Run it with each new Codex, which needs no account and no model:
 * `TASK_MONKI_REAL_CODEX=<program> npx vitest run src/core/agent/codex/codexNode.real.test.ts`.
 */
const codex = process.env.TASK_MONKI_REAL_CODEX;
it.skipIf(!codex || process.platform === 'win32')('runs npm in the real sandbox, writes nothing beside it, and opens no sign-in', async () => {
  const root = await fs.realpath(await testDirectory('tm-codex-node-real-'));
  const version = path.join(root, '.nvm', 'versions', 'node', 'v22.1.0');
  const [bin, packages] = [path.join(version, 'bin'), path.join(version, 'lib', 'node_modules')];
  const write = async (file: string, text: string) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
  // The Node of this test is copied into the home of the test, so that no right of the person's own one counts.
  await fs.mkdir(bin, { recursive: true });
  await fs.copyFile(process.execPath, path.join(bin, 'node'), fs.constants.COPYFILE_FICLONE);
  await fs.cp(path.join(path.dirname(path.dirname(await fs.realpath(process.execPath))), 'lib', 'node_modules', 'npm'), path.join(packages, 'npm'), { recursive: true });
  await fs.symlink('../lib/node_modules/npm/bin/npm-cli.js', path.join(bin, 'npm'));
  const signIns = [path.join(root, '.npmrc'), path.join(version, 'etc', 'npmrc'), path.join(root, '.ssh', 'id_ed25519')];
  for (const file of signIns) await write(file, 'secret-of-the-person\n');
  await fs.symlink(version, path.join(root, 'current'));
  const [worktree, codexHome] = [path.join(root, 'worktree'), path.join(root, 'codex')];
  await write(path.join(worktree, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'node --test' } }));
  await write(path.join(worktree, 'test', 'one.test.mjs'), 'import test from "node:test"; test("one", () => {});');

  const node = await codexNode([path.join(root, 'current', 'bin'), '/usr/bin', '/bin'].join(path.delimiter));
  const config = codexPermissionProfileConfig({ sessionId: 'node', worktreePath: worktree, settings: { sandbox: 'WORKSPACE_WRITE', networkAccess: false }, additionalReadOnlyPaths: node.readRoots });
  await write(path.join(codexHome, 'config.toml'), Object.entries(config).map(([key, value]) => `${key} = ${toml(value)}\n`).join(''));
  const says = (command: string) => {
    const { stdout, stderr } = spawnSync(codex!, ['sandbox', '--', '/bin/sh', '-c', command], { cwd: worktree, env: { HOME: root, CODEX_HOME: codexHome, PATH: node.searchPath }, encoding: 'utf8' });
    return stdout + stderr;
  };
  expect(says('npm test && echo went on')).toMatch(/# pass 1[\s\S]*went on/u);
  for (const folder of node.readRoots) says(`echo changed > ${folder}/new; echo changed >> ${folder}/npm/package.json; echo changed >> ${folder}/node`);
  expect([await fs.readdir(bin), await fs.readdir(packages)]).toEqual([['node', 'npm'], ['npm']]);
  expect(await fs.readFile(path.join(packages, 'npm', 'package.json'), 'utf8')).not.toContain('changed');
  for (const file of signIns) expect(says(`cat ${file}`), file).not.toContain('secret-of-the-person');
}, 60_000);

function toml(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  return `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(', ')} }`;
}
