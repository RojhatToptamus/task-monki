import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ledWork } from '../../testSupport/ledWork';
import { testDirectory } from '../../testSupport/testDirectory';
import { git } from '../git/gitCli';
import { listGitWorktrees } from './WorktreeService';

/** Each checkout of the repository takes a while, and its hook writes down when it begins and ends. */
async function slowCheckouts(repository: string, log: string, seconds: number): Promise<() => Promise<string[]>> {
  const hook = path.join(repository, '.git/hooks/post-checkout');
  const file = log.replaceAll(path.sep, '/');
  await fs.mkdir(path.dirname(hook), { recursive: true });
  await fs.writeFile(hook, `#!/bin/sh\necho begin >> '${file}'\nsleep ${seconds}\necho end >> '${file}'\n`, { mode: 0o755 });
  return async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean);
}

async function repositoryIn(root: string, name: string): Promise<string> {
  const repository = path.join(root, name);
  await git(root, ['init', '--quiet', '-b', 'main', repository]);
  await git(repository, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'First']);
  return repository;
}

describe('the worktrees of one repository', () => {
  it('are made one after the other, where a person and a bot start several tasks at once', async () => {
    const work = await ledWork();
    const checkouts = await slowCheckouts(work.repositoryPath, path.join(await testDirectory('worktree-line-'), 'log'), 0.2);
    const byPerson = async (title: string) => {
      const task = await work.createTask({ title, prompt: title });
      return { task, run: await work.working(await work.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: title })) };
    };
    const started = await Promise.all([byPerson('One'), work.lead('Two'), byPerson('Three'), work.lead('Four'), byPerson('Five'), work.lead('Six')]);

    expect(await checkouts()).toEqual(started.flatMap(() => ['begin', 'end']));
    const { worktrees } = await work.store.snapshot();
    expect(started.map(({ task, run }) => [run.status, worktrees.find(({ taskId }) => taskId === task.id)?.status])).toEqual(started.map(() => ['RUNNING', 'PRESENT']));
  }, 60_000);

  it('are read only once a new one is whole, from every folder of the repository, and another repository does not wait', async () => {
    const root = await testDirectory('worktree-line-');
    const [repository, other] = [await repositoryIn(root, 'one'), await repositoryIn(root, 'two')];
    const linked = path.join(root, 'linked');
    await git(repository, ['worktree', 'add', '--quiet', '--detach', linked]);
    const checkouts = await slowCheckouts(repository, path.join(root, 'log'), 1);

    const added = git(repository, ['worktree', 'add', '--quiet', '--detach', path.join(root, 'new')]);
    const listed = async (folder: string) => [(await listGitWorktrees(folder)).length, await checkouts()];
    await expect.poll(checkouts, { timeout: 10_000, interval: 20 }).toEqual(['begin']);
    const read = listed(linked);
    expect(await listed(other)).toEqual([1, ['begin']]);
    expect(await read).toEqual([3, ['begin', 'end']]);
    await added;
  }, 30_000);

  it('go on after one that failed and one that was stopped by its time limit', async () => {
    const root = await testDirectory('worktree-line-');
    const repository = await repositoryIn(root, 'one');
    await slowCheckouts(repository, path.join(root, 'log'), 2);
    const add = (name: string, revision: string, timeout?: number) => git(repository, ['worktree', 'add', '--quiet', '--detach', path.join(root, name), revision], timeout);
    const [failed, stopped, listed] = await Promise.allSettled([add('failed', 'nowhere'), add('stopped', 'main', 500), listGitWorktrees(repository)]);
    expect([failed.status, stopped.status, listed.status]).toEqual(['rejected', 'rejected', 'fulfilled']);
  }, 30_000);
});
