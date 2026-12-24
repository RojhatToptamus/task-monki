import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { GitHostAccount, GitHostLinkStatus } from '../shared/gitHost';
import type { GitHostLendRequest } from '../shared/host/desktopHost';
import { GitHostTokenLink, gitHostLoan, type GitHostLendAnswer, type GitHostLink, type GitHostTokenLinkOptions } from './gitHostLink';

export interface GitHubLinkOptions extends GitHostTokenLinkOptions {
  /** The folder `gh` runs in: one of the app's own, never a repository. */
  cwd: string;
}

/** What GitHub CLI on this computer answers for github.com: its sign-in's token, or why there is none. */
type CliSignIn = { token: string } | 'SIGNED_OUT' | 'MISSING';

/**
 * The person's github.com link on this computer: the token they pasted while one is kept, else the
 * sign-in of GitHub CLI. `gh auth token` is asked for each operation, so a sign-in or a sign-out in a
 * terminal counts at once; its token stays in memory for that operation and is never kept or shown.
 */
export class GitHubLink implements GitHostLink {
  /** GitHub CLI's part of the status, as last read. */
  private cli: Partial<GitHostLinkStatus> = {};
  /** Whose GitHub CLI's token is, asked of GitHub once per token, which is known here only by its digest. */
  private known: { digest: string; account: GitHostAccount } | undefined;

  /** The link through a pasted token, which goes first while it holds one. */
  private readonly token: GitHostTokenLink;

  constructor(private readonly options: GitHubLinkOptions) {
    this.token = new GitHostTokenLink({ ...options, emitStatus: () => this.publish() });
  }

  load(): Promise<void> {
    return this.token.load();
  }

  async status(): Promise<GitHostLinkStatus> {
    if (!this.token.holds) await this.readCli().catch(() => undefined);
    return this.combined();
  }

  async connect(token?: string): Promise<GitHostLinkStatus> {
    await this.token.connect(token);
    return this.combined();
  }

  async disconnect(): Promise<GitHostLinkStatus> {
    // Read first, so the row goes from the token to GitHub CLI's sign-in, where there is one.
    await this.readCli().catch(() => undefined);
    await this.token.disconnect();
    return this.combined();
  }

  async lend(request: GitHostLendRequest): Promise<GitHostLendAnswer> {
    if (this.token.holds) return this.token.lend(request);
    const before = JSON.stringify(this.cli);
    try {
      const read = await this.readCli();
      if (typeof read === 'string') return { ok: false, refusal: read };
      return { ok: true, loan: gitHostLoan(this.options.tokens, read.token, read.account, request.repository) };
    } catch {
      return { ok: false, refusal: 'UNAVAILABLE' };
    } finally {
      if (JSON.stringify(this.cli) !== before) this.publish();
    }
  }

  async refused(): Promise<void> {
    if (this.token.holds) return this.token.refused();
    // Asked again whose it is, which tells a token GitHub ended from a step it refused.
    this.known = undefined;
    await this.readCli().catch(() => undefined);
    this.publish();
  }

  /** GitHub CLI's token with whose it is, or why it lends none; throws where GitHub cannot be reached to say. */
  private async readCli(): Promise<{ token: string; account: GitHostAccount } | 'NOT_CONNECTED' | 'EXPIRED'> {
    const signIn = await cliSignIn(this.options.cwd);
    if (typeof signIn === 'string') {
      this.cli = { cli: signIn };
      return 'NOT_CONNECTED';
    }
    const digest = createHash('sha256').update(signIn.token).digest('hex');
    if (this.known?.digest !== digest) {
      this.token.clearFailure();
      this.cli = { state: 'connected', cli: 'SIGNED_IN' };
      const account = await this.options.tokens.account(signIn.token);
      if (account === 'EXPIRED') {
        this.cli = { state: 'expired', cli: 'SIGNED_OUT' };
        return 'EXPIRED';
      }
      this.known = { digest, account };
    }
    this.cli = { state: 'connected', cli: 'SIGNED_IN', account: this.known.account };
    return { token: signIn.token, account: this.known.account };
  }

  /** The pasted token's status while one is kept; else GitHub CLI's, with why the last paste failed or where to revoke it. */
  private combined(): GitHostLinkStatus {
    return this.token.holds ? this.token.current : { ...this.token.current, ...this.cli };
  }

  private publish(): void {
    this.options.emitStatus(this.combined());
  }
}

/** Asks `gh` for its github.com sign-in with a fixed command. What it prints is a secret: neither it nor an error carrying it is logged. */
function cliSignIn(cwd: string): Promise<CliSignIn> {
  return new Promise((resolve) => {
    execFile('gh', ['auth', 'token', '--hostname', 'github.com'], { cwd, timeout: 15_000, maxBuffer: 16 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        const token = stdout.trim();
        if (!error && token) resolve({ token });
        else resolve((error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'MISSING' : 'SIGNED_OUT');
      });
  });
}
