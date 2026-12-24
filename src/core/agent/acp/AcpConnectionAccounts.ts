import { createHash } from 'node:crypto';
import type { ConnectionAccount, ConnectionKind } from '../../../shared/connections';

/**
 * Each provider's account, as its CLI reports it: the parsers the profiles' connection
 * contracts name, and the opaque hash a connection records.
 */

/** A connection's account as its CLI reports it. */
export interface AcpConnectionAccount {
  signedIn: boolean;
  account?: ConnectionAccount;
  /** Opaque: a SHA-256 of the account's email. */
  accountHash?: string;
}

/** The account a Claude sign-in reports, as `auth status --json` prints it (Claude Code 2.1.328). */
export interface ClaudeAuthStatus {
  loggedIn: boolean;
  authMethod?: string;
  /** `firstParty`, or the cloud provider the person's own setup selects (`bedrock`, `vertex`, ...). */
  apiProvider?: string;
  /** Where an API key comes from: `ANTHROPIC_API_KEY`, `apiKeyHelper`, ... */
  apiKeySource?: string;
  email?: string;
  subscriptionType?: string;
  planTier?: string;
}

/** Reads `auth status --json`'s output; undefined for anything else. */
export function parseClaudeAuthStatus(stdout: string): ClaudeAuthStatus | undefined {
  const record = jsonObjectIn(stdout);
  if (!record || typeof record.loggedIn !== 'boolean') return undefined;
  const text = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= 320 ? value : undefined);
  const authMethod = text(record.authMethod);
  const apiProvider = text(record.apiProvider);
  const apiKeySource = text(record.apiKeySource);
  const email = text(record.email);
  const subscriptionType = text(record.subscriptionType);
  const planTier = text(record.planTier);
  return {
    loggedIn: record.loggedIn,
    ...(authMethod ? { authMethod } : {}),
    ...(apiProvider ? { apiProvider } : {}),
    ...(apiKeySource ? { apiKeySource } : {}),
    ...(email ? { email } : {}),
    ...(subscriptionType ? { subscriptionType } : {}),
    ...(planTier ? { planTier } : {})
  };
}

/** A plan's words, from Claude Code's subscription type and tier: "Pro", "Max 5x", "Team". */
export function claudePlanLabel(status: Pick<ClaudeAuthStatus, 'subscriptionType' | 'planTier'>): string | undefined {
  switch (status.planTier) {
    case 'max_5x':
      return 'Max 5x';
    case 'max_20x':
      return 'Max 20x';
  }
  const type = status.subscriptionType?.toLowerCase();
  if (!type || !/^[a-z_ ]{1,32}$/u.test(type)) return undefined;
  return type.split(/[_ ]+/u).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/**
 * A connection's account from Claude Code's `auth status`. A plan connection is signed in
 * only by a Claude plan, a key connection by its key, which names no person. The system
 * connection is the person's own setup: signed in by whatever pays for it there, a Claude plan,
 * an API key in their environment or a cloud provider, which its label names.
 */
export function claudeConnectionAccount(
  status: ClaudeAuthStatus,
  kind: ConnectionKind
): { signedIn: boolean; account?: ConnectionAccount; accountHash?: string } {
  if (!status.loggedIn) return { signedIn: false };
  if (kind === 'anthropic-key') return { signedIn: true };
  if (status.authMethod === 'claude.ai') {
    const plan = claudePlanLabel(status);
    return {
      signedIn: true,
      account: { label: status.email ?? 'Claude account', ...(plan ? { plan } : {}) },
      ...(status.email ? { accountHash: accountHashOf(status.email) } : {})
    };
  }
  // A plan connection pays with a Claude plan alone; a Console sign-in in its folder is none.
  if (kind !== 'system') return { signedIn: false };
  return { signedIn: true, account: { label: claudeSystemPayerLabel(status) } };
}

function claudeSystemPayerLabel(status: ClaudeAuthStatus): string {
  switch (status.apiProvider) {
    case 'bedrock':
      return 'Amazon Bedrock';
    case 'vertex':
      return 'Google Vertex AI';
    case 'foundry':
      return 'Microsoft Foundry';
  }
  return status.apiKeySource || status.authMethod === 'api_key' ? 'Anthropic API key' : 'Claude login';
}

/** The opaque hash a connection records of its account, whatever its provider: SHA-256 of its email. */
export function accountHashOf(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A connection's account from `auth status --json`'s output; undefined for any other output. */
export function claudeAccountOfStatus(
  output: { stdout: string },
  kind: ConnectionKind
): { signedIn: boolean; account?: ConnectionAccount; accountHash?: string } | undefined {
  const status = parseClaudeAuthStatus(output.stdout);
  return status ? claudeConnectionAccount(status, kind) : undefined;
}

/**
 * A connection's account from the first line `grok models` prints (Grok Build 1.0.46): "You are
 * logged in with …" for a sign-in, "You are not authenticated." for none, and for the person's own
 * login also an `XAI_API_KEY` or deployment key in their environment. A plan's process gets no key.
 */
export function grokAccountOfModels(output: { stdout: string }, kind: ConnectionKind): AcpConnectionAccount | undefined {
  const first = output.stdout.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  if (first === 'You are not authenticated.') return { signedIn: false };
  const login = /^You are logged in with (.{1,320})\.$/u.exec(first)?.[1];
  if (login) {
    const email = /^[^\s@]+@[^\s@]+$/u.test(login) ? login : undefined;
    return { signedIn: true, account: { label: email ?? 'Grok account' }, ...(email ? { accountHash: accountHashOf(email) } : {}) };
  }
  if (kind !== 'system') return /^You are (?:using XAI_API_KEY|authenticated via)/u.test(first) ? { signedIn: false } : undefined;
  if (first === 'You are using XAI_API_KEY.') return { signedIn: true, account: { label: 'xAI API key' } };
  if (first === 'You are authenticated via deployment key.') return { signedIn: true, account: { label: 'Grok deployment key' } };
  return undefined;
}

/** The one JSON object a CLI printed, from its first `{` to its last `}`; undefined for anything else. */
function jsonObjectIn(stdout: string): Record<string, unknown> | undefined {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return recordOf(JSON.parse(stdout.slice(start, end + 1)));
  } catch {
    return undefined;
  }
}
