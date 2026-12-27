import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { git } from '../git/gitCli';
import { readPullRequestTemplate } from './pullRequestTemplate';

async function repository() {
  const root = await testDirectory('pull-request-template');
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'Test']);
  await git(root, ['config', 'user.email', 'test@example.com']);
  const commit = async (files: Record<string, string | Buffer>) => {
    await git(root, ['rm', '-rqf', '--ignore-unmatch', '.']);
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), content);
    }
    await git(root, ['add', '-A']);
    await git(root, ['commit', '-q', '--allow-empty', '-m', 'Files']);
    return (await git(root, ['rev-parse', 'HEAD'])).trim();
  };
  return { root, commit };
}

it('finds the template where each host does, in any case, and has none where the host has none', async () => {
  const { root, commit } = await repository();
  const read = async (files: Record<string, string | Buffer>, provider: 'GITHUB' | 'GITLAB' = 'GITHUB') => readPullRequestTemplate(root, await commit(files), provider);
  expect(await read({ 'PULL_REQUEST_TEMPLATE.md': 'root', 'docs/pull_request_template.md': 'docs', '.github/pull_request_template.md': '\uFEFFgithub\r\nlines\r\n' })).toBe('github\nlines');
  expect(await read({ 'PULL_REQUEST_TEMPLATE.md': 'root', 'docs/pull_request_template.md': 'docs' })).toBe('root');
  expect(await read({ 'docs/Pull_Request_Template.txt': 'docs' })).toBe('docs');
  // A folder of templates is a choice that the person makes on the host.
  expect(await read({ '.github/PULL_REQUEST_TEMPLATE/feature.md': 'feature', 'src/pull_request_template.md': 'code' })).toBeUndefined();
  expect(await read({ '.gitlab/merge_request_templates/Default.md': 'default', '.gitlab/merge_request_templates/Release.md': 'release' }, 'GITLAB')).toBe('default');
  expect(await read({ '.github/pull_request_template.md': 'github' }, 'GITLAB')).toBeUndefined();
});

it('reads the commit and not the checkout, and refuses what is no short text', async () => {
  const { root, commit } = await repository();
  const base = await commit({ '.github/pull_request_template.md': 'from the base' });
  await fs.writeFile(path.join(root, '.github/pull_request_template.md'), 'from the agent');
  expect(await readPullRequestTemplate(root, base, 'GITHUB')).toBe('from the base');
  expect(await readPullRequestTemplate(root, await commit({ '.github/pull_request_template.md': 'x'.repeat(33 * 1024) }), 'GITHUB')).toBeUndefined();
  expect(await readPullRequestTemplate(root, await commit({ '.github/pull_request_template.md': Buffer.from([0x50, 0x00, 0xff]) }), 'GITHUB')).toBeUndefined();
  await fs.rm(path.join(root, '.github'), { recursive: true });
  await fs.mkdir(path.join(root, '.github'));
  await fs.writeFile(path.join(root, 'secret.txt'), 'secret');
  await fs.symlink('../secret.txt', path.join(root, '.github/pull_request_template.md'));
  await git(root, ['add', '-A']);
  await git(root, ['commit', '-qm', 'Link']);
  expect(await readPullRequestTemplate(root, (await git(root, ['rev-parse', 'HEAD'])).trim(), 'GITHUB')).toBeUndefined();
});
