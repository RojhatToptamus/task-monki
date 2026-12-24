import { git, gitSucceeds, isGitObjectId } from './gitCli';

/**
 * Every path a push of `head` changes, a rename as both its paths, read before anything is sent: from
 * the newest of `remoteHeads` that `head` builds on, else from the task's base. Only Task Monki's own
 * records bound the range, never a ref in the checkout, which whatever works in it can move: the heads
 * are those Task Monki pushed or observed on the platform, and the base is the one it recorded, moved
 * only by a base merge Task Monki made. Nothing reaches the network.
 */
export async function readPushedPaths(input: {
  cwd: string;
  /** The task's recorded base. */
  base: string;
  head: string;
  /** The branch's heads on the remote that Task Monki recorded. */
  remoteHeads: ReadonlyArray<string | undefined>;
}): Promise<string[]> {
  const { cwd, base, head } = input;
  let remote: string | undefined;
  for (const tip of input.remoteHeads) {
    if (!tip || !isGitObjectId(tip) || !await gitSucceeds(cwd, ['merge-base', '--is-ancestor', tip, head])) continue;
    if (!remote || await gitSucceeds(cwd, ['merge-base', '--is-ancestor', remote, tip])) remote = tip;
  }
  return (await git(cwd, ['diff', '--name-only', '-z', '--no-renames', remote ?? base, head])).split('\0').filter(Boolean);
}
