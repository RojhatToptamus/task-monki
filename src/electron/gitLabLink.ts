import fs from 'node:fs/promises';
import {
  GITLAB_ENDPOINTS,
  gitLabCommitIdentity,
  gitLabRepositoryAddresses,
  gitLabTokenDelivers,
  gitLabTokenPage,
  isGitLabToken,
  readGitLabAccount,
  type GitLabEndpoints
} from '../core/gitlab/gitLabAccount';
import type { GitHostAccount, GitHostLinkStatus } from '../shared/gitHost';
import type { GitHostLendRequest, GitHostLoan, GitHostLoanRefusal } from '../shared/host/desktopHost';
import { keychainAvailable, writePrivateJson, type ConnectionKeyEncryption } from './connectionKeys';

/**
 * Where GitLab is for this computer's link: gitlab.com, or in a development build a stand-in named
 * by `TASK_MONKI_GITLAB_URL` and `TASK_MONKI_GITLAB_API_URL`. A packaged app takes no override, so
 * nothing in its environment sends the person's token elsewhere.
 */
export function gitLabLinkEndpoints(env: NodeJS.ProcessEnv, packaged: boolean): GitLabEndpoints {
  const webUrl = env.TASK_MONKI_GITLAB_URL?.trim();
  const apiUrl = env.TASK_MONKI_GITLAB_API_URL?.trim();
  if (packaged || !webUrl || !apiUrl) return GITLAB_ENDPOINTS;
  return { webUrl: webUrl.replace(/\/+$/u, ''), apiUrl: apiUrl.replace(/\/+$/u, '') };
}

/** What main answers the host for a loan: the loan, or why it lent nothing. */
export type GitHostLendAnswer = { ok: true; loan: GitHostLoan } | { ok: false; refusal: GitHostLoanRefusal };

/**
 * The link's file (0600), beside connections' keys: its secret is `safeStorage` ciphertext. It is
 * written whole, one write at a time and in order; `value` is read when its turn comes, and
 * undefined writes nothing.
 */
class LinkFile {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string, private readonly key: string) {}

  /** What the file keeps under its key; a file that cannot be read keeps nothing. */
  read(): Promise<unknown> {
    return fs.readFile(this.file, 'utf8').then((text) => {
      try {
        return (JSON.parse(text) as Record<string, unknown> | null)?.[this.key];
      } catch {
        return undefined;
      }
    }, () => undefined);
  }

  /** Keeps `value()` under the key, or nothing when it is null; writes nothing when it is undefined. */
  write(value: () => unknown): Promise<void> {
    const next = this.writing.then(async () => {
      const content = value();
      if (content !== undefined) await writePrivateJson(this.file, content === null ? {} : { [this.key]: content });
    });
    this.writing = next.catch(() => undefined);
    return next;
  }
}

export interface GitLabLinkOptions {
  /** The link's own file (0600): the account, and the token as `safeStorage` ciphertext. */
  file: string;
  encryption: ConnectionKeyEncryption;
  platform?: NodeJS.Platform;
  endpoints: GitLabEndpoints;
  emitStatus(status: GitHostLinkStatus): void;
}

/** What is kept between starts. */
interface StoredToken {
  account: GitHostAccount;
  /** The access token, as `safeStorage` ciphertext (base64). */
  token: string;
  /** GitLab no longer takes it. */
  expired?: true;
}

/**
 * The person's gitlab.com link on this computer, held in Electron main: a personal, group or project
 * access token (`api` and `write_repository` scopes) they paste, which the page hands to main through
 * the desktop's own bridge, never a host operation. Main checks it once, with GitLab's `/user` and
 * the token's own description (active, with both scopes), keeps it as `safeStorage` ciphertext, and
 * lends it per operation. GitLab ends a token by its own policy: when GitLab refuses one this lent
 * and no longer says whose it is, the link expires.
 */
export class GitLabLink {
  private stored: StoredToken | undefined;
  private current: GitHostLinkStatus = { state: 'disconnected' };
  /** Moves on each disconnect and new link, so work begun before one never lands after it. */
  private generation = 0;
  private readonly file: LinkFile;

  constructor(private readonly options: GitLabLinkOptions) {
    this.file = new LinkFile(options.file, 'gitlab');
  }

  async load(): Promise<void> {
    const stored = await this.file.read();
    if (!isStoredToken(stored)) return;
    this.stored = stored;
    this.current = stored.expired ? { state: 'expired', account: stored.account } : this.connected(stored.account);
  }

  status(): GitHostLinkStatus {
    return this.current;
  }

  /** Checks a pasted token with GitLab and keeps it: connected as its account, or why not. */
  async connect(token?: string): Promise<GitHostLinkStatus> {
    // Not a GitLab access token at all: said here, since GitLab never sees it.
    if (!isGitLabToken(token)) return this.publish({ state: 'error', error: 'TOKEN_MALFORMED' });
    if (!keychainAvailable(this.options.encryption, this.options.platform)) return this.publish({ state: 'error', error: 'KEYCHAIN_UNAVAILABLE' });
    this.generation += 1;
    const generation = this.generation;
    const checked = await Promise.all([readGitLabAccount(this.options.endpoints, token), gitLabTokenDelivers(this.options.endpoints, token)])
      .catch(() => undefined);
    if (generation !== this.generation) return this.current;
    if (!checked) return this.publish({ state: 'error', error: 'SIGN_IN_FAILED' });
    const [account, delivers] = checked;
    // GitLab refused it (401), or took it without both scopes (or answered 403 for them).
    if (account === 'EXPIRED') return this.publish({ state: 'error', error: 'TOKEN_REFUSED' });
    if (delivers === false) return this.publish({ state: 'error', error: 'TOKEN_SCOPES' });
    let sealed: string;
    try {
      sealed = this.options.encryption.encryptString(token).toString('base64');
    } catch {
      return this.publish({ state: 'error', error: 'KEYCHAIN_UNAVAILABLE' });
    }
    const stored = { account, token: sealed };
    try {
      await this.file.write(() => (generation === this.generation ? stored : undefined));
    } catch {
      return generation === this.generation ? this.publish({ state: 'error', error: 'SIGN_IN_FAILED' }) : this.current;
    }
    if (generation !== this.generation) return this.current;
    this.stored = stored;
    return this.publish(this.connected(account));
  }

  /**
   * Deletes the link here: every later loan is refused, and loans under way finish with the token
   * they hold. Only GitLab ends its token, so the row then links to its page for it.
   */
  async disconnect(): Promise<GitHostLinkStatus> {
    this.generation += 1;
    const account = this.stored?.account ?? this.current.account;
    this.publish({ state: 'revoked', ...(account ? { account } : {}) });
    this.stored = undefined;
    try {
      await this.file.write(() => null);
    } catch {
      return this.publish({ state: 'revoked', ...(account ? { account } : {}), disconnectFailed: true });
    }
    return this.publish({ state: 'disconnected', grantPage: gitLabTokenPage(this.options.endpoints) });
  }

  /** The token for one operation on one project, with its addresses and the person's noreply identity. */
  async lend(request: GitHostLendRequest): Promise<GitHostLendAnswer> {
    const { stored } = this;
    if (!stored || this.current.state === 'revoked') return { ok: false, refusal: 'NOT_CONNECTED' };
    if (this.current.state === 'expired') return { ok: false, refusal: 'EXPIRED' };
    const token = this.decrypt(stored.token);
    if (!token) return { ok: false, refusal: 'EXPIRED' };
    return {
      ok: true,
      loan: { token, urls: gitLabRepositoryAddresses(this.options.endpoints, request.repository), identity: gitLabCommitIdentity(stored.account) }
    };
  }

  /**
   * GitLab refused a token this lent (401). GitLab also answers 401 to an account that may not do a
   * step, so the token expires only when GitLab no longer says whose it is.
   */
  async refused(): Promise<void> {
    const stored = this.stored;
    if (!stored || this.current.state !== 'connected') return;
    const generation = this.generation;
    const token = this.decrypt(stored.token);
    const account = token ? await readGitLabAccount(this.options.endpoints, token).catch(() => undefined) : 'EXPIRED';
    if (account !== 'EXPIRED' || generation !== this.generation) return;
    // Kept as over, so a restart shows the token expired rather than connected.
    this.stored = { ...stored, expired: true };
    await this.file.write(() => (generation === this.generation ? this.stored : undefined)).catch(() => undefined);
    this.publish({ state: 'expired', account: stored.account });
  }

  private connected(account: GitHostAccount): GitHostLinkStatus {
    return { state: 'connected', account, grantPage: gitLabTokenPage(this.options.endpoints) };
  }

  private decrypt(ciphertext: string): string | undefined {
    try {
      return this.options.encryption.decryptString(Buffer.from(ciphertext, 'base64')) || undefined;
    } catch {
      return undefined;
    }
  }

  private publish(status: GitHostLinkStatus): GitHostLinkStatus {
    this.current = status;
    this.options.emitStatus(status);
    return status;
  }
}

function isStoredToken(value: unknown): value is StoredToken {
  if (!value || typeof value !== 'object') return false;
  const { account, token, expired } = value as Record<string, unknown>;
  const { login, id } = (account ?? {}) as Record<string, unknown>;
  return typeof token === 'string' && (expired === undefined || expired === true) && typeof login === 'string' && typeof id === 'number';
}
