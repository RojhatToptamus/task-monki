import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { canonicalProspectivePath, isPathWithin } from './PreviewPaths';

describe('PreviewPaths', () => {
  it('canonicalizes a missing path through its nearest existing ancestor', async () => {
    const root = await testDirectory('task-monki-paths-');
    const aliasRoot = root.startsWith('/private/var/') ? root.replace(/^\/private/, '') : root;
    const candidate = path.join(aliasRoot, 'missing', 'child');
    const canonical = await canonicalProspectivePath(candidate);
    expect(canonical).toBe(path.join(await fs.realpath(root), 'missing', 'child'));
  });

  // Counted as where the link sits, a missing folder outside the worktree would read as missing
  // inside it, and so tell whether the link's target is there.
  it('follows a link whose target is missing to where it points', async () => {
    const root = await fs.realpath(await testDirectory('task-monki-paths-'));
    await fs.mkdir(path.join(root, 'worktree'));
    await fs.symlink(path.join(root, 'elsewhere', 'gone'), path.join(root, 'worktree', 'link'));
    expect(await canonicalProspectivePath(path.join(root, 'worktree', 'link', 'child'))).toBe(path.join(root, 'elsewhere', 'gone', 'child'));
    await fs.symlink('loop', path.join(root, 'worktree', 'loop'));
    await expect(canonicalProspectivePath(path.join(root, 'worktree', 'loop'))).rejects.toMatchObject({ code: 'ELOOP' });
  });

  it('does not treat prefix siblings as contained paths', () => {
    expect(isPathWithin('/tmp/preview', '/tmp/preview/generation')).toBe(true);
    expect(isPathWithin('/tmp/preview', '/tmp/preview-other')).toBe(false);
  });
});
