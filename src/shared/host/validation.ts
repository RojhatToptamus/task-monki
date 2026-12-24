import { HostError } from './errors';

/**
 * Structural checks for host operation inputs and the hub link's frames. A refusal is a
 * `HostError` with code `INVALID`.
 */
export function fail(problem: string): never {
  throw new HostError('INVALID', `Invalid input: ${problem}.`);
}

/** What one frame, token or remote input may hold, checked by the hub and the host alike. */
export const LINK_LIMITS = {
  instructionCharacters: 65_536,
  /** A request a member writes for the driver, and a driver's or author's note on one. */
  requestCharacters: 4_000,
  noteCharacters: 1_000,
  titleCharacters: 200,
  /** An operation token, a preview token, or a tunnel request's token. */
  tokenCharacters: 8_192,
  decisionBytes: 65_536,
  eventsPerFrame: 512,
  /** A provider's id of an agent item, as live output names it. */
  providerItemIdCharacters: 512,
  /** A team's members in one `members` frame. */
  membersPerTeam: 10_000
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** Identity is established by the host or the hub, never claimed in a caller's input. */
export const IDENTITY_KEYS: ReadonlySet<string> = new Set(['actor', 'author', 'createdBy', 'decidedBy', 'personId', 'verifiedBy', 'hostId']);

export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  return value as Record<string, unknown>;
}

/**
 * Refuses a request that names who acts among its own fields: the host takes that from who is
 * calling. Data inside a field is not a claim: a pull request discussion's author, or the fields
 * of an agent's form, are what the person or the platform said.
 */
export function refuseIdentityFields(request: Record<string, unknown>): void {
  for (const key of Object.keys(request)) {
    if (IDENTITY_KEYS.has(key)) fail(`it claims an identity (${key}); the host takes identity from who is calling`);
  }
}

export function exactKeys(
  message: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string
): void {
  for (const key of Object.keys(message)) {
    if (!required.includes(key) && !optional.includes(key)) fail(`${label} has an unexpected field ${JSON.stringify(key)}`);
  }
  for (const key of required) {
    if (message[key] === undefined) fail(`${label} is missing ${key}`);
  }
}

export function uuid(message: Record<string, unknown>, key: string): void {
  if (typeof message[key] !== 'string' || !UUID.test(message[key])) fail(`${key} must be a UUID`);
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** A runtime's id, as a host's catalog names it: its task runtime's, or a stand-in's in a check. */
const RUNTIME_ID = /^[a-z0-9-]{1,64}$/u;

export function runtimeId(value: unknown, label = 'runtimeId'): string {
  if (typeof value !== 'string' || !RUNTIME_ID.test(value)) fail(`${label} must be a runtime's id`);
  return value;
}

export function opaqueId(message: Record<string, unknown>, key: string, nullable = false): void {
  if (nullable && message[key] === null) return;
  if (typeof message[key] !== 'string' || !OPAQUE_ID.test(message[key])) fail(`${key} must be an identifier`);
}

export function counter(message: Record<string, unknown>, key: string, minimum: number): void {
  const value = message[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${key} must be an integer of at least ${minimum}`);
  }
}

export function timestamp(message: Record<string, unknown>, key: string): void {
  const value = message[key];
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    fail(`${key} must be a canonical timestamp`);
  }
}

export function text(value: unknown, label: string, limit: number): void {
  if (typeof value !== 'string' || value.trim().length === 0) fail(`${label} must be non-empty text`);
  if (value.length > limit) fail(`${label} is too long`);
  wellFormed(value, label);
}

/** Text that reaches a store, a file or Git: a lone surrogate names no character and is refused. */
export function wellFormed(value: string, label: string): void {
  if (/\p{Cs}/u.test(value)) fail(`${label} must be well-formed text`);
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly unknown[]).includes(value)) fail(`${label} must be one of ${allowed.join(', ')}`);
  return value as T;
}

/** Base64url without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) fail('the token is not base64url');
  let binary: string;
  try {
    binary = atob(value.replace(/-/gu, '+').replace(/_/gu, '/'));
  } catch {
    fail('the token is not base64url');
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** JSON with object keys sorted at every level, so a signer and a verifier hash the same bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
