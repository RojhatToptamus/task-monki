import { git, gitSucceeds, isGitObjectId } from './gitCli';

/** What a push changes on the remote branch, read before anything is sent. */
export interface PushedChanges {
  /** Every path the push changes; a rename counts as both its paths. */
  paths: string[];
  /**
   * The host's protected paths among them: `OWN` lists those the branch changes since the task's
   * base, `BASE` those the push changes only because the branch merged a newer base.
   */
  protectedChange?: { cause: 'OWN' | 'BASE'; paths: string[] };
  /** A recorded remote head of the branch that `head` does not hold: the remote has commits the branch lacks. */
  remoteAhead: boolean;
}

/**
 * Reads what a push of `head` changes: from the newest of `remoteHeads` that `head` builds on, else
 * from the task's base. Only Task Monki's own records bound the range, never a ref in the checkout,
 * which whatever works in it can move: the heads are those Task Monki pushed or observed on the
 * platform, and the base is the one it recorded, moved only by a base merge Task Monki made.
 * Nothing reaches the network.
 */
export async function readPushedChanges(input: {
  cwd: string;
  /** The task's recorded base. */
  base: string;
  head: string;
  /** The branch's heads on the remote that Task Monki recorded. */
  remoteHeads: ReadonlyArray<string | undefined>;
  /** Path prefixes the host refuses to take from Task Monki; none for a host that refuses none. */
  protectedPaths: readonly string[];
}): Promise<PushedChanges> {
  const { cwd, base, head } = input;
  let remote: string | undefined;
  let remoteAhead = false;
  for (const tip of input.remoteHeads) {
    if (!tip || !isGitObjectId(tip)) continue;
    if (!await gitSucceeds(cwd, ['merge-base', '--is-ancestor', tip, head])) remoteAhead = true;
    else if (!remote || await gitSucceeds(cwd, ['merge-base', '--is-ancestor', remote, tip])) remote = tip;
  }
  const from = remote ?? base;
  const paths = await changedPaths(cwd, from, head);
  const touched = paths.filter((path) => input.protectedPaths.some((prefix) => path.startsWith(prefix)));
  if (touched.length === 0) return { paths, remoteAhead };
  const own = from === base ? new Set(touched) : new Set(await changedPaths(cwd, base, head));
  const owned = touched.filter((path) => own.has(path));
  return {
    paths,
    protectedChange: owned.length > 0 ? { cause: 'OWN', paths: owned } : { cause: 'BASE', paths: touched },
    remoteAhead
  };
}

async function changedPaths(cwd: string, from: string, to: string): Promise<string[]> {
  return (await git(cwd, ['diff', '--name-only', '-z', '--no-renames', from, to])).split('\0').filter(Boolean);
}
