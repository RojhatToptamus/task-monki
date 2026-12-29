import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { mergeBlockers, type GateFacts } from '../../shared/botGate';
import { git } from '../git/gitCli';
import { committedFiles } from './committedFiles';

it('reads from Git what the gate has to know: a test that moved away, other scripts, and nothing where Git cannot say it', async () => {
  const folder = await testDirectory('task-monki-committed-files-');
  const run = (args: readonly string[]) => git(folder, [...args]);
  const write = async (file: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true });
    await fs.writeFile(path.join(folder, file), text);
  };
  const commit = async () => {
    await run(['add', '-A']);
    await run(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Change']);
    return (await run(['rev-parse', 'HEAD'])).trim();
  };
  await run(['init', '-q', '-b', 'main']);
  await write('src/sum.test.ts', 'it(\'adds\', () => {\n  expect(1 + 1).toBe(2);\n});\n');
  await write('package.json', JSON.stringify({ scripts: { test: 'vitest' }, dependencies: {} }));
  await write('web/package.json', JSON.stringify({ scripts: { test: 'vitest' } }));
  const base = await commit();
  await run(['mv', 'src/sum.test.ts', 'src/sum.txt']);
  await write('package.json', JSON.stringify({ scripts: { test: 'vitest' }, dependencies: { zod: '1' } }));
  await write('web/package.json', JSON.stringify({ scripts: { test: 'true' } }));
  const head = await commit();
  // The base goes on, which is no part of the change.
  await run(['checkout', '-q', '-b', 'other', base]);
  await write('README.md', 'More.\n');
  const moved = await commit();

  const files = await committedFiles(run, moved, head);
  expect(files?.map(({ path: file, deleted, scriptsChanged }) => [file, deleted, scriptsChanged])).toEqual([
    ['package.json', undefined, false], ['src/sum.test.ts', true, undefined], ['src/sum.txt', undefined, undefined], ['web/package.json', undefined, true]
  ]);
  const says = (paths: string[]) => mergeBlockers({ change: { id: 'c1', files: files!.filter(({ path: file }) => paths.includes(file)) } } as unknown as GateFacts).filter((reason) => reason === 'TOUCHES_CHECKS' || reason === 'WEAKENS_TESTS');
  expect([says(['package.json']), says(['web/package.json']), says(['src/sum.test.ts'])]).toEqual([[], ['TOUCHES_CHECKS'], ['WEAKENS_TESTS']]);
  expect(await committedFiles(run, base, 'f'.repeat(40))).toBeUndefined();
});
