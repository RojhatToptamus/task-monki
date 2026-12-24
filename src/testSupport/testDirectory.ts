import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

const removal = { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 10 : 0 } as const;

/**
 * A temporary folder for the running test, removed when the test ends, after its `afterEach`
 * hooks have closed what works in it. Call it from a test or a `beforeEach`; a folder for a
 * whole file belongs to `beforeAll` and its own `afterAll`.
 */
export async function testDirectory(prefix: string): Promise<string> {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  onTestFinished(() => fs.promises.rm(directory, removal));
  return directory;
}
