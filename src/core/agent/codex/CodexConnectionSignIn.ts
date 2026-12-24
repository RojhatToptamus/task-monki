import { createHash, randomUUID } from 'node:crypto';
import type {
  ConnectionAccount,
  ConnectionSignInStep
} from '../../../shared/connections';
import type {
  AgentConnectionSignIn,
  AgentConnectionSignInResult
} from '../AgentRuntimeAdapter';
import type { CodexRpcClient } from './CodexRpcClient';
import type { ServerNotification } from './protocol/generated/ServerNotification';
import type { Account } from './protocol/generated/v2/Account';
import type { LoginAccountResponse } from './protocol/generated/v2/LoginAccountResponse';
import type { PlanType } from './protocol/generated/PlanType';

/** A device code expires 15 minutes after Codex prints it. */
export const CODEX_DEVICE_CODE_LIFETIME_MS = 15 * 60_000;

/** A connection's account as Codex reports it (`account/read`). */
export interface CodexConnectionAccount {
  signedIn: boolean;
  account?: ConnectionAccount;
  accountHash?: string;
}

/** Each plan by the name Codex gives it, shortened to the plan itself. */
const PLAN_LABELS: Readonly<Record<PlanType, string | undefined>> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  prolite: 'Pro',
  pro: 'Pro (More)',
  promax: 'Pro (Max)',
  team: 'Team',
  self_serve_business_prolite: 'Business',
  self_serve_business_usage_based: 'Business',
  business: 'Business',
  ent26: 'Enterprise',
  hc_consumption: 'Enterprise',
  law: 'Enterprise',
  finserv: 'Enterprise',
  enterprise_cbp_automation: 'Enterprise',
  enterprise_cbp_usage_based: 'Enterprise',
  enterprise: 'Enterprise',
  edu: 'Edu',
  edu_plus: 'Edu Plus',
  edu_pro: 'Edu Pro',
  sci: 'Academic Researchers',
  sci_plus: 'Academic Researchers Plus',
  unknown: undefined
};

/**
 * The account a connection signs in as. A ChatGPT account is named by its email and plan,
 * and recorded as the SHA-256 of its email, its one stable identity in the protocol. A key or
 * Bedrock account has no name: the page names a key by its last four characters.
 */
export function codexConnectionAccount(account: Account | null): CodexConnectionAccount {
  if (!account) return { signedIn: false };
  if (account.type !== 'chatgpt') return { signedIn: true };
  const plan = PLAN_LABELS[account.planType];
  return {
    signedIn: true,
    account: { label: account.email ?? 'ChatGPT account', ...(plan ? { plan } : {}) },
    ...(account.email
      ? { accountHash: createHash('sha256').update(account.email.trim().toLowerCase()).digest('hex') }
      : {})
  };
}

/**
 * One ChatGPT sign-in on a connection's own App Server: `account/login/start` with
 * `chatgpt` or `chatgptDeviceCode`, ended by `account/login/completed`, a cancel, or the App
 * Server stopping. Codex keeps the sign-in in the connection's home. Its time is the connection
 * service's, which cancels it, so a sign-in that runs out of time returns to its previous state.
 */
export class CodexConnectionSignIn implements AgentConnectionSignIn {
  readonly id = randomUUID();
  readonly done: Promise<AgentConnectionSignInResult>;

  private resolveDone!: (result: AgentConnectionSignInResult) => void;
  private readonly listeners = new Set<(step: ConnectionSignInStep) => void>();
  private step?: ConnectionSignInStep;
  private loginId?: string;
  /** Completions that arrived before `account/login/start` answered with their login. */
  private readonly early: Array<{ loginId: string | null; success: boolean; error: string | null }> = [];
  private settled = false;
  private readonly onNotification = (notification: ServerNotification) => {
    if (notification.method !== 'account/login/completed') return;
    if (this.loginId === undefined) {
      this.early.push(notification.params);
      return;
    }
    this.complete(notification.params);
  };

  private constructor(
    private readonly client: CodexRpcClient,
    private readonly method: 'BROWSER' | 'DEVICE_CODE',
    private readonly readAccount: () => Promise<CodexConnectionAccount>
  ) {
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
  }

  /** Starts a sign-in; rejects when Codex does not begin one. */
  static async start(input: {
    client: CodexRpcClient;
    method: 'BROWSER' | 'DEVICE_CODE';
    readAccount: () => Promise<CodexConnectionAccount>;
    now?: () => number;
  }): Promise<CodexConnectionSignIn> {
    const signIn = new CodexConnectionSignIn(input.client, input.method, input.readAccount);
    await signIn.begin(input.now ?? Date.now);
    return signIn;
  }

  onStep(listener: (step: ConnectionSignInStep) => void): () => void {
    this.listeners.add(listener);
    if (this.step) listener(this.step);
    return () => this.listeners.delete(listener);
  }

  async cancel(): Promise<void> {
    if (this.settled) return;
    this.settle({ ok: false, code: 'SIGN_IN_FAILED', detail: 'The sign-in was canceled.' });
    await this.sendCancel();
  }

  private async begin(now: () => number): Promise<void> {
    this.client.events.on('notification', this.onNotification);
    void this.client.whenClosed().then(() =>
      this.settle({
        ok: false,
        code: 'SIGN_IN_FAILED',
        detail: 'Codex stopped before the sign-in finished.'
      })
    );
    let response: LoginAccountResponse;
    try {
      response = await this.client.request(
        'account/login/start',
        this.method === 'BROWSER' ? { type: 'chatgpt' } : { type: 'chatgptDeviceCode' }
      );
    } catch (error) {
      this.settle({ ok: false, code: 'SIGN_IN_FAILED', detail: errorMessage(error) });
      throw error;
    }
    if (this.method === 'BROWSER' && response.type === 'chatgpt') {
      this.loginId = response.loginId;
      this.step = { kind: 'BROWSER', url: response.authUrl };
    } else if (this.method === 'DEVICE_CODE' && response.type === 'chatgptDeviceCode') {
      this.loginId = response.loginId;
      this.step = {
        kind: 'DEVICE_CODE',
        url: response.verificationUrl,
        code: response.userCode,
        expiresAt: new Date(now() + CODEX_DEVICE_CODE_LIFETIME_MS).toISOString()
      };
    } else {
      const failure = new Error(`Codex answered a ${this.method} sign-in with a ${response.type} login.`);
      this.settle({ ok: false, code: 'SIGN_IN_FAILED', detail: failure.message });
      throw failure;
    }
    if (this.settled) return;
    for (const listener of this.listeners) listener(this.step);
    for (const completion of this.early.splice(0)) this.complete(completion);
  }

  /**
   * A completion ends this sign-in when it names its login. One that names none is this one's
   * too: a ChatGPT connection's App Server runs no other login.
   */
  private complete(params: { loginId: string | null; success: boolean; error: string | null }): void {
    if (this.settled || (params.loginId !== null && params.loginId !== this.loginId)) return;
    if (!params.success) {
      this.settle({
        ok: false,
        code: 'SIGN_IN_FAILED',
        ...(params.error ? { detail: params.error } : {})
      });
      return;
    }
    // The account is read before the sign-in counts as done, so `connected` names it.
    this.settled = true;
    this.release();
    void this.readAccount().then(
      (account) =>
        this.resolveDone(
          account.signedIn
            ? {
                ok: true,
                ...(account.account ? { account: account.account } : {}),
                ...(account.accountHash ? { accountHash: account.accountHash } : {})
              }
            : {
                ok: false,
                code: 'SIGN_IN_FAILED',
                detail: 'Codex reported no account after the sign-in.'
              }
        ),
      (error: unknown) =>
        this.resolveDone({ ok: false, code: 'SIGN_IN_FAILED', detail: errorMessage(error) })
    );
  }

  private settle(result: AgentConnectionSignInResult): void {
    if (this.settled) return;
    this.settled = true;
    this.release();
    this.resolveDone(result);
  }

  private release(): void {
    this.client.events.off('notification', this.onNotification);
  }

  private async sendCancel(): Promise<void> {
    if (!this.loginId) return;
    try {
      await this.client.request('account/login/cancel', { loginId: this.loginId }, 5_000);
    } catch {
      // The App Server ended the login, or stopped; either way it is over.
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
