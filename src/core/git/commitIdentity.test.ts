import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { commitIdentityEnvironment } from './commitIdentity';
import { git } from './gitCli';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Left alone, Git names a commit after the computer's user and host.
it('takes the names Git has, else the ones the person gave, and never one Git guessed', async () => {
  const root = await testDirectory('task-monki-commit-identity-');
  const globalConfig = path.join(root, 'gitconfig');
  await fs.writeFile(globalConfig, '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  const repository = path.join(root, 'repository');
  await fs.mkdir(repository);
  await git(repository, ['init', '-b', 'main']);
  await git(repository, ['config', 'user.email', 'dana@work.invalid']);
  const kept = { name: 'Dana Reyes', email: 'dana@example.invalid' };

  await expect(commitIdentityEnvironment(repository, undefined)).rejects.toMatchObject({ code: 'COMMIT_IDENTITY_REQUIRED' });
  expect(await commitIdentityEnvironment(repository, kept)).toEqual({
    GIT_AUTHOR_NAME: kept.name, GIT_AUTHOR_EMAIL: kept.email, GIT_COMMITTER_NAME: kept.name, GIT_COMMITTER_EMAIL: kept.email
  });

  await git(repository, ['config', 'user.name', 'Dana R.']);
  expect(await commitIdentityEnvironment(repository, kept)).toEqual({});
});
