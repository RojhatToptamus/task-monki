import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { git } from './gitCli';

const TIMEOUT_MS = 120_000;
/** A larger change is told by its files alone. */
const MAX_BYTES = 64 * 1024 * 1024;

/**
 * The id of the change from `base` to `tree`. It is made of the changed lines with those around them, so it stays the
 * same when the base moves without touching them, and is another one after any edit: of a space, a mode or a binary
 * file, which counts by its object. Undefined without a change, and where this Git cannot say it (before 2.39).
 * `scratch`: a folder for the patch. Git writes it there itself, because its bytes are no text.
 */
export async function changeId(input: { cwd: string; base: string; tree: string; scratch: string; env?: NodeJS.ProcessEnv }): Promise<string | undefined> {
  const patch = path.join(input.scratch, `patch-${randomUUID()}`);
  try {
    await git(input.cwd, [
      'diff-tree', '-r', '-p', '-M', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, input.base, input.tree
    ], { timeout: TIMEOUT_MS, env: input.env });
    if ((await fs.stat(patch)).size > MAX_BYTES) return undefined;
    const answer = await git(input.cwd, ['patch-id', '--verbatim'], { timeout: TIMEOUT_MS, stdin: await fs.readFile(patch) });
    return answer.trim().split(' ')[0] || undefined;
  } catch {
    return undefined;
  } finally {
    await fs.rm(patch, { force: true });
  }
}
