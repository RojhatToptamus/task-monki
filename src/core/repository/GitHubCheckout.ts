import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserFacingError } from '../../shared/userFacingError';
import { git, UNTRUSTED_CHECKOUT_GIT_ENV } from '../git/gitCli';
import { gitHostGitAddress } from '../remote/RemoteCheckout';
import { safeCliMessage } from '../remote/RemoteWorkError';
import { expanded, shortened } from './ProjectFolder';

/** As long as the step that carries it at most. */
const GET_MS = 60 * 60_000;
const RECEIVED = /(?:Receiving|Unpacking) objects:\s+(\d{1,3})%/gu;

/**
 * Gets a repository from GitHub into a new folder at `place`, with the access that this runs in. It comes into a
 * hidden folder beside the goal, which takes its name at the end. So the folder is there whole or not at all.
 */
export async function checkOutGitHubRepository(repository: string, place: string, onPercent: (percent: number) => void, home = os.homedir()): Promise<string> {
  const parent = expanded(place, home);
  const goal = path.join(parent, repository.split('/')[1]!);
  const taken = () => fs.lstat(goal).then(() => { throw new UserFacingError(`${shortened(goal, home)} already exists. Add it by its path.`); }, () => undefined);
  await taken();
  await fs.mkdir(parent, { recursive: true });
  const folder = await fs.mkdtemp(path.join(parent, `.${path.basename(goal)}-`));
  try {
    const origin = `https://github.com/${repository}.git`;
    const url = gitHostGitAddress(origin)!;
    const listHead = () => git(folder, ['ls-remote', '--symref', '--', url, 'HEAD'], { timeout: 60_000 });
    await git(folder, ['init', '--quiet']);
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(await listHead())?.[1];
    if (!branch) throw new UserFacingError(`${repository} has no commits yet. Push one first.`);
    await git(folder, ['remote', 'add', 'origin', origin]);
    // Without Git's own access here, its large files stay pointers in every worktree instead of a failure.
    await git(folder, ['config', 'lfs.fetchexclude', '*']);
    let percent = 0;
    await git(folder, ['fetch', '--progress', '--no-recurse-submodules', '--no-write-fetch-head', '--', url, '+refs/heads/*:refs/remotes/origin/*'], {
      timeout: GET_MS,
      onStderr: (text) => {
        const last = Number([...text.matchAll(RECEIVED)].at(-1)?.[1] ?? percent);
        if (last > percent) onPercent(percent = last);
      }
    });
    await git(folder, ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`]);
    await git(folder, ['checkout', '--quiet', '-b', branch, '--track', `origin/${branch}`], { timeout: GET_MS, env: UNTRUSTED_CHECKOUT_GIT_ENV });
    // A step that the person canceled meanwhile answers no more.
    await listHead();
    await taken();
    await fs.rename(folder, goal);
    return goal;
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true });
    if (error instanceof UserFacingError) throw error;
    throw new UserFacingError(`${repository} did not arrive from GitHub.`, { detail: safeCliMessage(error) });
  }
}
