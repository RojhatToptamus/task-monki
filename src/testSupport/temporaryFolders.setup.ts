import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Each test file works in a temporary folder of its own and must leave it empty. A folder a test
// makes and never removes, or a file a program it starts leaves behind, stays on the developer's
// disk after every run.
const machineTemporary = os.tmpdir();
const fileTemporary = fs.mkdtempSync(path.join(machineTemporary, 'task-monki-test-file-'));
const temporaryKeys = process.platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR'];
const previous = Object.fromEntries(temporaryKeys.map((key) => [key, process.env[key]]));
for (const key of temporaryKeys) process.env[key] = fileTemporary;

afterAll(() => {
  for (const key of temporaryKeys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  // Node's compile cache, which npm and npx keep in the temporary folder on purpose, is not a
  // test's leftover.
  const left = fs.readdirSync(fileTemporary).filter((entry) => entry !== 'node-compile-cache');
  fs.rmSync(fileTemporary, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 10 : 0 });
  if (left.length > 0) {
    throw new Error(
      `This test file left ${left.length} entr${left.length === 1 ? 'y' : 'ies'} in its temporary folder: ` +
        `${left.slice(0, 10).join(', ')}${left.length > 10 ? ', …' : ''}. Remove what each test creates.`
    );
  }
});
