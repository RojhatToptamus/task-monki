import { AsyncLocalStorage } from 'node:async_hooks';
import type { GitHostCondition } from '../../shared/gitHost';
import type { GitIdentity } from '../../shared/taskCommits';

/**
 * A Git host token for one operation on one repository, as its lender lent it. It is held in memory
 * for that operation alone: never in an environment Git or the agent sees, a configuration file, a
 * file or a command line.
 */
export interface GitHostCredential {
  token: string;
  /** The user name Git's credential protocol sends with the token, which its host's adapter names. */
  username: string;
  /** The host it was lent for, as its adapter names it (`github.com`, `gitlab.com`). */
  host: string;
  /** The repository it was lent for. */
  repository: { owner: string; name: string };
  /** The exact https addresses Git may send it to, the one Git reaches first. */
  urls: readonly string[];
  /** Who authors and commits every commit made in its scope, where its place names the person. */
  identity?: GitIdentity;
  /** The host account the token is, where its place lends the person's own (This computer's link). */
  login?: string;
}

/** A scope's credential, until its work ends: work it started that runs on after (a timer) finds none. */
interface Scope {
  credential: GitHostCredential;
  open: boolean;
  /** The host refused the credential while the work ran. */
  refused: boolean;
}
const scope = new AsyncLocalStorage<Scope>();
/** Why a read runs with no credential: its lender refused one, for a condition the person can act on. */
const unlent = new AsyncLocalStorage<GitHostCondition>();

/** One line of Git's credential protocol: no line break, no NUL. */
const PROTOCOL_VALUE = /^[^\s\0]+$/u;

/**
 * Runs `work` with `credential`: Git commands and Git host API calls it makes may use it, and
 * nothing after it ends. Only a lender's loan opens a scope (`withGitHostLoan`), so no credential
 * reaches Git that its place did not lend. `ended` hears, as the work ends, whether the host
 * refused the credential meanwhile.
 */
export async function openGitHostScope<T>(credential: GitHostCredential, work: () => Promise<T>, ended: (refused: boolean) => void): Promise<T> {
  if (!PROTOCOL_VALUE.test(credential.token) || !PROTOCOL_VALUE.test(credential.username)) {
    throw new Error('The Git host credential is not one Task Monki can pass on.');
  }
  if (credential.urls.length === 0) throw new Error('A Git host credential needs the addresses it may be sent to.');
  for (const url of credential.urls) {
    // Each becomes part of a configuration key: one line, no credential of its own.
    if (!/^https?:\/\/[^\s@/]+\/\S+$/u.test(url)) throw new Error('A Git host credential may go only to an http(s) address without credentials.');
  }
  const held: Scope = {
    credential: {
      ...credential,
      repository: { ...credential.repository },
      urls: [...credential.urls],
      ...(credential.identity ? { identity: { ...credential.identity } } : {})
    },
    open: true,
    refused: false
  };
  try {
    return await scope.run(held, work);
  } finally {
    held.open = false;
    ended(held.refused);
  }
}

/** The host refused the credential of the scope this runs in, whether or not the work goes on. */
export function refuseGitHostScope(): void {
  const held = scope.getStore();
  if (held?.open) held.refused = true;
}

/** The credential of the scope this runs in, while its work is under way. */
export function readGitHostScope(): GitHostCredential | undefined {
  const held = scope.getStore();
  return held?.open ? held.credential : undefined;
}

/** Runs `work`, a read, with no credential because its lender refused one for `condition`. */
export function runUnlent<T>(condition: GitHostCondition, work: () => Promise<T>): Promise<T> {
  return unlent.run(condition, work);
}

/** Why the read this runs in holds no credential, where its lender refused one. */
export function readUnlentCondition(): GitHostCondition | undefined {
  return unlent.getStore();
}
