import type { ConnectionCatalog } from '../../connectionCatalog';
import {
  CONNECTION_ERROR_CODES,
  CONNECTION_KIND,
  CONNECTION_STATES,
  type ActiveConnections,
  type ConnectionSignInStep,
  type ConnectionSummary,
  type MembersOwnAccounts,
  type TeamUsage
} from '../../connections';
import { SEAL_CHALLENGE, type SealChallenge } from '../../seal';
import { counter, exactKeys, fail, isUuid, oneOf, record, runtimeId, timestamp } from '../validation';
import { modelEntry } from './discourseInputs';

/**
 * What crosses back for a person's own connections on a runner: an answer is shown only in the shapes
 * below. A key crosses only sealed.
 */

/** A connection's id: a managed connection's UUID, or `system:<runtime>` for the team's source. */
const CONNECTION_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|system:[a-z0-9-]{1,64})$/u;
const SHORT_TEXT = 320;
const MESSAGE_TEXT = 1_000;
/** The most connections one person reads on one runner: one of each kind, and the team's sources. */
const CONNECTIONS_MAX = 32;
const MODELS_MAX = 200;
/** The longest sign-in address a step may carry. */
const SIGN_IN_URL_MAX = 2_048;

function connectionId(value: unknown, label = 'connectionId'): string {
  if (typeof value !== 'string' || !CONNECTION_ID.test(value)) fail(`${label} must be a connection's id`);
  return value;
}

function shortText(value: unknown, label: string, most = SHORT_TEXT): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > most) fail(`${label} must be text of at most ${most} characters`);
  return value;
}

function signInId(value: unknown): string {
  // As `TerminalSignIn` and the connection service make it: a UUID.
  if (!isUuid(value)) fail('signInId must be a sign-in\'s id');
  return value;
}

// What crosses back.

export function connectionSummaryResult(value: unknown): ConnectionSummary {
  const summary = record(value, 'a connection');
  exactKeys(summary, ['id', 'kind', 'runtimeId', 'place', 'state', 'runningTurns', 'forgettable'],
    ['account', 'keyLastFour', 'error', 'recoveringTurns', 'signIn'], 'a connection');
  connectionId(summary.id, 'id');
  if (typeof summary.kind !== 'string' || !CONNECTION_KIND.test(summary.kind)) fail('kind must be a connection\'s kind');
  runtimeId(summary.runtimeId);
  const place = record(summary.place, 'place');
  if (place.kind === 'RUNNER') {
    exactKeys(place, ['kind', 'hostId'], [], 'place');
    shortText(place.hostId, 'place.hostId', 128);
  } else fail('place must be a runner');
  oneOf(summary.state, CONNECTION_STATES, 'state');
  counter(summary, 'runningTurns', 0);
  if (summary.recoveringTurns !== undefined) counter(summary, 'recoveringTurns', 1);
  if (typeof summary.forgettable !== 'boolean') fail('forgettable must be a boolean');
  if (summary.keyLastFour !== undefined && (typeof summary.keyLastFour !== 'string' || !/^[\x21-\x7e]{1,4}$/u.test(summary.keyLastFour))) {
    fail('keyLastFour must be at most four characters');
  }
  if (summary.account !== undefined) {
    const account = record(summary.account, 'account');
    exactKeys(account, ['label'], ['plan'], 'account');
    shortText(account.label, 'account.label');
    if (account.plan !== undefined) shortText(account.plan, 'account.plan', 128);
  }
  if (summary.error !== undefined) {
    const error = record(summary.error, 'error');
    exactKeys(error, ['code', 'message'], [], 'error');
    oneOf(error.code, CONNECTION_ERROR_CODES, 'error.code');
    shortText(error.message, 'error.message', MESSAGE_TEXT);
  }
  if (summary.signIn !== undefined) {
    const signIn = record(summary.signIn, 'signIn');
    exactKeys(signIn, ['id', 'startedAt'], ['step'], 'signIn');
    signInId(signIn.id);
    timestamp(signIn, 'startedAt');
    if (signIn.step !== undefined) signInStep(signIn.step);
  }
  return summary as unknown as ConnectionSummary;
}

/** A sign-in's step as it leaves the runner: an `https` address the person opens, and a device code where one is shown. */
function signInStep(value: unknown): ConnectionSignInStep {
  const step = record(value, 'signIn.step');
  const url = (raw: unknown) => {
    if (typeof raw !== 'string' || raw.length > SIGN_IN_URL_MAX || !/^https:\/\/[^\s"'<>\u0000-\u001f\u007f]+$/u.test(raw)) fail('signIn.step.url must be an https address');
    return raw;
  };
  switch (step.kind) {
    case 'BROWSER':
      exactKeys(step, ['kind', 'url'], [], 'signIn.step');
      url(step.url);
      break;
    case 'PASTE_CODE':
      exactKeys(step, ['kind', 'url'], ['rejected'], 'signIn.step');
      url(step.url);
      if (step.rejected !== undefined && typeof step.rejected !== 'boolean') fail('signIn.step.rejected must be a boolean');
      break;
    case 'DEVICE_CODE':
      exactKeys(step, ['kind', 'url', 'code', 'expiresAt'], [], 'signIn.step');
      url(step.url);
      shortText(step.code, 'signIn.step.code', 64);
      timestamp(step, 'expiresAt');
      break;
    default:
      fail('signIn.step.kind must be a sign-in step');
  }
  return step as unknown as ConnectionSignInStep;
}

export function connectionSummariesResult(value: unknown): ConnectionSummary[] {
  if (!Array.isArray(value) || value.length > CONNECTIONS_MAX) fail('connections must be a bounded list');
  return value.map(connectionSummaryResult);
}

/** The admin switch for the members of a runner's team. */
export function membersOwnAccountsResult(value: unknown): MembersOwnAccounts {
  const accounts = record(value, 'the accounts');
  exactKeys(accounts, ['allowed'], [], 'the accounts');
  if (typeof accounts.allowed !== 'boolean') fail('allowed must be a boolean');
  return { allowed: accounts.allowed };
}

/** People a team's usage may list: a team's members, and any who left it this month. */
const TEAM_USAGE_PEOPLE_MAX = 1_000;

/** What the team's sources paid for on a runner this month, by person. */
export function teamUsageResult(value: unknown): TeamUsage {
  const usage = record(value, 'the team\'s usage');
  exactKeys(usage, ['month', 'people'], [], 'the team\'s usage');
  if (typeof usage.month !== 'string' || !/^\d{4}-\d{2}$/u.test(usage.month)) fail('the month must be YYYY-MM');
  if (!Array.isArray(usage.people) || usage.people.length > TEAM_USAGE_PEOPLE_MAX) fail('the people must be a bounded list');
  for (const entry of usage.people as unknown[]) {
    const row = record(entry, 'a person\'s usage');
    exactKeys(row, ['personId', 'requests', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'costMicroUsd'], [], 'a person\'s usage');
    if (row.personId !== null && (typeof row.personId !== 'string' || row.personId.length === 0 || row.personId.length > 128)) fail('personId must be a person or null');
    for (const key of ['requests', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'costMicroUsd']) counter(row, key, 0);
  }
  return usage as unknown as TeamUsage;
}

export function activeConnectionsResult(value: unknown): ActiveConnections {
  const active = record(value, 'the active sources');
  if (Object.keys(active).length > CONNECTIONS_MAX) fail('the active sources must be a bounded list');
  for (const [id, source] of Object.entries(active)) connectionId(source, runtimeId(id));
  return active as ActiveConnections;
}

export function connectionCatalogResult(value: unknown): ConnectionCatalog[] {
  if (!Array.isArray(value) || value.length > CONNECTIONS_MAX) fail('catalogs must be a bounded list');
  return value.map((entry) => {
    const catalog = record(entry, 'a catalog');
    exactKeys(catalog, ['connectionId', 'runtimeId', 'models', 'state', 'startable'], ['refreshedAt', 'error', 'unavailableReason'], 'a catalog');
    const id = connectionId(catalog.connectionId);
    runtimeId(catalog.runtimeId);
    oneOf(catalog.state, CONNECTION_STATES, 'state');
    if (typeof catalog.startable !== 'boolean') fail('startable must be a boolean');
    if (catalog.refreshedAt !== undefined) timestamp(catalog, 'refreshedAt');
    if (catalog.error !== undefined) shortText(catalog.error, 'error', MESSAGE_TEXT);
    if (catalog.unavailableReason !== undefined) shortText(catalog.unavailableReason, 'unavailableReason', MESSAGE_TEXT);
    if (!Array.isArray(catalog.models) || catalog.models.length > MODELS_MAX) fail('models must be a bounded list');
    const models = catalog.models.map((model) => {
      const { connectionId: modelConnection, ...rest } = record(model, 'a model');
      if (modelConnection !== id) fail('a model names another connection');
      return { ...modelEntry(rest), connectionId: id };
    });
    return { ...(catalog as unknown as ConnectionCatalog), models };
  });
}

export function sealChallengeResult(value: unknown): SealChallenge {
  const challenge = record(value, 'the challenge');
  exactKeys(challenge, ['challenge', 'expiresAt'], [], 'the challenge');
  if (typeof challenge.challenge !== 'string' || !SEAL_CHALLENGE.test(challenge.challenge)) fail('challenge must be base64url');
  timestamp(challenge, 'expiresAt');
  return challenge as unknown as SealChallenge;
}
