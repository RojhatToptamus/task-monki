import { describe, expect, it } from 'vitest';
import { pushYourself } from './pushYourself';

const base: Parameters<typeof pushYourself>[0] = {
  task: {},
  repository: { kind: 'FOLDER', remotes: (['fetch', 'push'] as const).map((direction) => ({ name: 'origin', url: 'https://github.com/acme/widgets.git', direction })) },
  worktree: { status: 'PRESENT', branchName: 'task/fix-it' },
  gitSnapshot: { status: 'COMMITTED_UNPUSHED', headSha: 'a'.repeat(40), commitsAheadOfBase: 1 },
  check: undefined, links: { GITHUB: { state: 'disconnected' } }, hasPullRequest: false
};

describe('the command that pushes a task\'s branch', () => {
  // The person runs it in their own shell, and an imported checkout's branch is named by someone else.
  it('keeps a branch name one word of a shell command', () => {
    expect(pushYourself({ ...base, worktree: { status: 'PRESENT', branchName: "x;$(id)'s" } })?.command).toBe(`git push -u origin 'x;$(id)'\\''s'`);
  });

  it('stands for a GitLab project on a person\'s server, which delivers to GitHub alone', () => {
    const repository = { ...base.repository!, remotes: base.repository!.remotes.map((remote) => ({ ...remote, url: 'https://gitlab.com/acme/widgets.git' })) };
    const links = { GITHUB: { state: 'connected' as const }, GITLAB: { state: 'connected' as const } };
    expect(pushYourself({ ...base, repository, links, server: true })).toEqual({ command: 'git push -u origin task/fix-it', noHost: true });
    expect(pushYourself({ ...base, repository, links })).toBeUndefined();
    expect(pushYourself({ ...base, links, server: true })).toBeUndefined();
  });

  it('stands only while the branch holds commits nobody pushed', () => {
    expect(pushYourself({ ...base, gitSnapshot: { ...base.gitSnapshot!, status: 'DIRTY' } })).toEqual({ connects: 'GITHUB' });
    expect(pushYourself({ ...base, gitSnapshot: { ...base.gitSnapshot!, status: 'PUSHED' } })).toEqual({ connects: 'GITHUB' });
  });

  it('pushes work on an opened pull request to that pull request\'s own branch', () => {
    const task = { remoteSource: { pullRequest: { headRefName: 'feature' } } } as unknown as typeof base.task;
    const check = { status: 'LFS_FILES' as const, headSha: base.gitSnapshot!.headSha!, error: 'Holds Git LFS files.' };
    expect(pushYourself({ ...base, task, check, hasPullRequest: true })).toEqual({ command: 'git push origin task/fix-it:feature', reason: 'Holds Git LFS files.' });
    expect(pushYourself({ ...base, task, hasPullRequest: true })).toBeUndefined();
  });
});
