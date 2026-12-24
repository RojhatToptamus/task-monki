import fs from 'node:fs/promises';
import type { GitHostAccount, GitHostLinkStatus } from '../shared/gitHost';
import type { GitHostLendRequest, GitHostLoan, GitHostLoanRefusal } from '../shared/host/desktopHost';
import { keychainAvailable, writePrivateJson, type ConnectionKeyEncryption } from './connectionKeys';

/** What a link needs of its host, whose adapter gives it: its tokens, whose one is, and what a loan of one carries. */
export interface GitHostTokens {
  /** Whether a pasted text is a token of the host's that a person makes. */
  isToken(value: unknown): value is string;
  /** Whose a pasted token is, where the host takes it and it may deliver. */
  check(token: string): Promise<GitHostAccount | 'TOKEN_REFUSED' | 'TOKEN_SCOPES'>;
  /** Whose the token is; `EXPIRED` where the host no longer takes it. */
  account(token: string): Promise<GitHostAccount | 'EXPIRED'>;
  /** A repository's https address, where Git may take a loan's token. */
  address(repository: { owner: string; name: string }): string;
  /** The host's page of the person's tokens, where they revoke the one Task Monki held. */
  page: string;
}

/** One person's link to one Git host in main: it lends a token per operation, and never shows one. */
export interface GitHostLink {
  load(): Promise<void>;
  status(): Promise<GitHostLinkStatus>;
  connect(token?: string): Promise<GitHostLinkStatus>;
  disconnect(): Promise<GitHostLinkStatus>;
  lend(request: GitHostLendRequest): Promise<GitHostLendAnswer>;
  /** The host refused a token this lent (401). */
  refused(): Promise<void>;
}

/** What main answers the host for a loan: the loan, or why it lent nothing. */
export type GitHostLendAnswer = { ok: true; loan: GitHostLoan } | { ok: false; refusal: GitHostLoanRefusal };

/** A loan of `token` for one repository: its addresses with and without `.git`, and the person it acts as. */
export function gitHostLoan(tokens: GitHostTokens, token: string, account: GitHostAccount, repository: GitHostLendRequest['repository']): GitHostLoan {
  const address = tokens.address(repository);
  return { token, urls: [`${address}.git`, address], login: account.login };
}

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

export interface GitHostTokenLinkOptions {
  /** The link's own file (0600): the account, and the token as `safeStorage` ciphertext under `key`. */
  file: string;
  key: string;
  tokens: GitHostTokens;
  encryption: ConnectionKeyEncryption;
  platform?: NodeJS.Platform;
  emitStatus(status: GitHostLinkStatus): void;
}

/** What is kept between starts. */
interface StoredToken {
  account: GitHostAccount;
  /** The access token, as `safeStorage` ciphertext (base64). */
  token: string;
  /** The host no longer takes it. */
  expired?: true;
}

/**
 * The person's link to a Git host on this computer through an access token they paste, held in
 * Electron main: the page hands the token to main through the desktop's own bridge, never a host
 * operation. Main checks it once with the host (`GitHostTokens.check`), keeps it as `safeStorage`
 * ciphertext, and lends it per operation. A host ends a token by its own policy: when it refuses one
 * this lent and no longer says whose it is, the link expires.
 */
export class GitHostTokenLink implements GitHostLink {
  private stored: StoredToken | undefined;
  current: GitHostLinkStatus = { state: 'disconnected' };
  /** Moves on each disconnect and new link, so work begun before one never lands after it. */
  private generation = 0;
  private readonly file: LinkFile;

  constructor(private readonly options: GitHostTokenLinkOptions) {
    this.file = new LinkFile(options.file, options.key);
  }

  async load(): Promise<void> {
    const stored = await this.file.read();
    if (!isStoredToken(stored)) return;
    this.stored = stored;
    this.current = stored.expired ? { state: 'expired', account: stored.account } : this.connected(stored.account);
  }

  async status(): Promise<GitHostLinkStatus> {
    return this.current;
  }

  /** Whether a pasted token is what this link stands on: one is kept, or its deletion is not over. */
  get holds(): boolean {
    return this.stored !== undefined || this.current.state === 'revoked';
  }

  /** Forgets why the last paste failed, once the person is connected another way. */
  clearFailure(): void {
    if (this.current.state === 'error') this.current = { state: 'disconnected' };
  }

  /** Checks a pasted token with its host and keeps it: connected as its account, or why not. */
  async connect(token?: string): Promise<GitHostLinkStatus> {
    const { tokens } = this.options;
    // Not a token of the host's at all: said here, since the host never sees it.
    if (!tokens.isToken(token)) return this.publish({ state: 'error', error: 'TOKEN_MALFORMED' });
    if (!keychainAvailable(this.options.encryption, this.options.platform)) return this.publish({ state: 'error', error: 'KEYCHAIN_UNAVAILABLE' });
    this.generation += 1;
    const generation = this.generation;
    const account = await tokens.check(token).catch(() => 'SIGN_IN_FAILED' as const);
    if (generation !== this.generation) return this.current;
    if (typeof account === 'string') return this.publish({ state: 'error', error: account });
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
   * they hold. Only the host ends its token, so the row then links to its page for it.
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
    return this.publish({ state: 'disconnected', grantPage: this.options.tokens.page });
  }

  /** The token for one operation on one repository, with its addresses. */
  async lend(request: GitHostLendRequest): Promise<GitHostLendAnswer> {
    const { stored } = this;
    if (!stored || this.current.state === 'revoked') return { ok: false, refusal: 'NOT_CONNECTED' };
    const token = stored.expired ? undefined : this.decrypt(stored.token);
    if (!token) return { ok: false, refusal: 'EXPIRED' };
    return { ok: true, loan: gitHostLoan(this.options.tokens, token, stored.account, request.repository) };
  }

  /** GitLab also answers 401 to an account that may not do a step, so the token expires only when its host no longer says whose it is. */
  async refused(): Promise<void> {
    const stored = this.stored;
    if (!stored || this.current.state !== 'connected') return;
    const generation = this.generation;
    const token = this.decrypt(stored.token);
    const account = token ? await this.options.tokens.account(token).catch(() => undefined) : 'EXPIRED';
    if (account !== 'EXPIRED' || generation !== this.generation) return;
    // Kept as over, so a restart shows the token expired rather than connected.
    this.stored = { ...stored, expired: true };
    await this.file.write(() => (generation === this.generation ? this.stored : undefined)).catch(() => undefined);
    this.publish({ state: 'expired', account: stored.account });
  }

  private connected(account: GitHostAccount): GitHostLinkStatus {
    return { state: 'connected', account, grantPage: this.options.tokens.page };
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
  const { login } = (account ?? {}) as Record<string, unknown>;
  return typeof token === 'string' && (expired === undefined || expired === true) && typeof login === 'string';
}
