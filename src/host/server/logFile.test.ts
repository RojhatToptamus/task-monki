import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { logToFile } from './logFile';

it('keeps the newest of what a host logs, within two files of a fixed size', async () => {
  const { stdout, stderr } = process;
  const [out, error] = [stdout.write, stderr.write];
  onTestFinished(() => { stdout.write = out; stderr.write = error; });
  const file = path.join(await testDirectory('tm-log-'), 'host.log');
  await fs.writeFile(file, 'an earlier host\n');

  logToFile(file);
  for (let line = 0; line < 60; line += 1) stderr.write(`${line} ${'é'.repeat(25_000)}\n`);
  stdout.write('x'.repeat(5_000_000));
  stdout.write('the end\n');

  const sizes = await Promise.all([file, `${file}.1`].map(async (name) => (await fs.stat(name)).size));
  expect(Math.max(...sizes)).toBeLessThanOrEqual(1024 * 1024);
  expect(await fs.readFile(file, 'utf8')).toBe('the end\n');
  expect((await fs.readdir(path.dirname(file))).sort()).toEqual(['host.log', 'host.log.1']);
});
