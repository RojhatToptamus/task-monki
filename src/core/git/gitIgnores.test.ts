import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configureGitExecutablePath, git } from './gitCli';
import { GitIgnoreChecks } from './gitIgnores';

const roots: string[] = [];
afterEach(async () => {
  configureGitExecutablePath(undefined);
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('checking paths against Git\'s ignore rules together', () => {
  // One path Git cannot judge, such as one in a submodule, never sends the rest of its batch to Git
  // one at a time, and a checkout Git cannot open is not asked again for each path.
  it.runIf(process.platform !== 'win32')('judges the others of a batch with a path Git cannot judge in a few calls, and asks once where Git cannot open the checkout', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-ignores-'));
    roots.push(root);
    const repository = path.join(root, 'repository');
    await fs.mkdir(repository);
    await git(repository, ['init', '--quiet']);
    await fs.writeFile(path.join(repository, '.gitignore'), '.env*\n');
    await git(repository, ['add', '.gitignore']);
    await git(repository, ['commit', '--quiet', '-m', 'Start'], { env: { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    // A submodule's place, which Git judges no path inside.
    await git(repository, ['update-index', '--add', '--cacheinfo', `160000,${(await git(repository, ['rev-parse', 'HEAD'])).trim()},vendor`]);
    // Git, counting the times it is started.
    const trace = path.join(root, 'trace');
    const counted = path.join(root, 'git');
    await fs.writeFile(counted, `#!/bin/sh\necho started >> '${trace}'\nexec git "$@"\n`, { mode: 0o755 });
    configureGitExecutablePath(counted);
    const calls = async () => (await fs.readFile(trace, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;

    const checks = new GitIgnoreChecks();
    const paths = Array.from({ length: 40 }, (_, index) => (index % 4 === 0 ? `.env.${index}` : `src/file-${index}.ts`));
    const verdicts = await Promise.all([...paths, 'vendor/inside.ts'].map((relative) => checks.ignores(repository, relative)));
    expect(verdicts).toEqual([...paths.map((relative) => relative.startsWith('.env')), true]);
    expect(await calls()).toBeLessThanOrEqual(13);

    const outside = path.join(root, 'outside');
    await fs.mkdir(outside);
    await fs.rm(trace);
    expect(await Promise.all(paths.map((relative) => checks.ignores(outside, relative)))).toEqual(paths.map(() => true));
    expect(await calls()).toBe(1);
  });
});
