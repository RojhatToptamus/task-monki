import { fromBase64Url, toBase64Url } from './host/validation';

/**
 * Sealing a value to a runner: a person's API key or a pasted sign-in code, sealed in
 * the client to the runner's X25519 key, relayed by the hub, which cannot open it, and opened only
 * by that runner. HPKE (RFC 9180) in base mode: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and
 * AES-256-GCM, built on WebCrypto's X25519, HMAC and AES-GCM alone, so the browser, the desktop and
 * the runner run this same code. Sealing keeps a key out of the hub's storage and logs and away from
 * a hub that only watches. It does not stop a hostile hub, which serves the browser's page and signs
 * its members' calls.
 */

/** The version of a sealed value's shape. */
export const SEAL_VERSION = 1;

/** What a sealed value is for; the runner opens one only for the operation that takes it. */
export type SealPurpose = 'connection-key' | 'connection-code';

/**
 * What a seal is bound to: its six fields, in this order, are HPKE's `info` and the AEAD's
 * additional data. The runner rebuilds it from the verified call, never from the sealed value: its
 * own host id and seal key, the sender the token names, the connection the input names, and a
 * challenge it issued to that sender.
 */
export interface SealContext {
  purpose: SealPurpose;
  hostId: string;
  keyId: string;
  personId: string;
  connectionId: string;
  challenge: string;
}

/** The fields of `SealContext` in their canonical order. */
export const SEAL_CONTEXT_FIELDS = ['purpose', 'hostId', 'keyId', 'personId', 'connectionId', 'challenge'] as const;

/** A sealed value as it crosses the hub: the runner key it is for, the challenge it answers, and the HPKE output. */
export interface SealedValue {
  v: typeof SEAL_VERSION;
  keyId: string;
  challenge: string;
  /** HPKE's encapsulated key, base64url. */
  enc: string;
  /** The ciphertext with its tag, base64url. */
  ct: string;
}

/**
 * A runner's sealing key as its `facts` frame states it, and the hub passes it to clients:
 * the X25519 public key (raw, base64url), its id, and the runner's Ed25519 host key's signature over
 * `sealKeySigningInput` (base64url).
 */
export interface RunnerSealKey {
  keyId: string;
  publicKey: string;
  signature: string;
}

/** A challenge the runner issued to one person, which one seal answers once (`getSealChallenge`). */
export interface SealChallenge {
  challenge: string;
  expiresAt: string;
}

/** The most a sealed value's plaintext may hold: an API key or a pasted code. */
export const SEAL_PLAINTEXT_MAX_BYTES = 4096;

const KEM_ID = 0x0020;
const KDF_ID = 0x0001;
/** HPKE's AEAD ids: 1 is AES-128-GCM (RFC 9180's test vectors A.1), 2 is AES-256-GCM (what Task Monki seals with). */
type AeadId = 0x0001 | 0x0002;
const SEAL_AEAD: AeadId = 0x0002;
const N_SECRET = 32;
const N_NONCE = 12;
const MODE_BASE = 0x00;
/** PKCS #8's prefix for a raw X25519 private key, which WebCrypto does not import raw. */
const X25519_PKCS8_PREFIX = hex('302e020100300506032b656e04220420');
/** A challenge as the runner issues it: base64url. */
export const SEAL_CHALLENGE = /^[A-Za-z0-9_-]{22,128}$/u;
/** A seal key's id (`sealKeyIdOf`): 8 bytes in hex. */
export const SEAL_KEY_ID = /^[0-9a-f]{16}$/u;

const encoder = new TextEncoder();

/** Bytes backed by an `ArrayBuffer`, as WebCrypto takes them. */
type Bytes = Uint8Array<ArrayBuffer>;

/**
 * The canonical encoding of a seal's context: each field of `SEAL_CONTEXT_FIELDS`, in order, as its
 * UTF-8 length in two bytes, big-endian, and its UTF-8 bytes.
 */
export function encodeSealContext(context: SealContext): Bytes {
  const parts: Bytes[] = [];
  for (const field of SEAL_CONTEXT_FIELDS) {
    const value = context[field];
    if (typeof value !== 'string' || value.length === 0) throw new Error(`The seal's ${field} is missing.`);
    const bytes = encoder.encode(value);
    if (bytes.byteLength > 0xffff) throw new Error(`The seal's ${field} is too long.`);
    parts.push(i2osp(bytes.byteLength, 2), bytes);
  }
  return concat(...parts);
}

/** What the runner's host key signs to vouch for its seal key: domain-separated, bound to the host and the key id. */
export function sealKeySigningInput(hostId: string, keyId: string, publicKey: string): Bytes {
  return encoder.encode(`task-monki-seal-key\n${hostId}\n${keyId}\n${publicKey}`);
}

/** A seal key's id: the first 8 bytes of SHA-256 of its raw public key, in hex. */
export async function sealKeyIdOf(publicKey: string): Promise<string> {
  const digest = new Uint8Array(await subtle().digest('SHA-256', fromBase64Url(publicKey)));
  return toHex(digest.subarray(0, 8));
}

/** Whether this WebCrypto seals and checks seal keys: X25519 and Ed25519. */
export async function sealingSupported(): Promise<boolean> {
  try {
    await subtle().generateKey({ name: 'X25519' }, false, ['deriveBits']);
    await subtle().generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    return true;
  } catch {
    return false;
  }
}

/** A runner's new seal key pair. The private key is extractable, so the runner can store it. */
export async function generateSealKeyPair(): Promise<CryptoKeyPair> {
  return subtle().generateKey({ name: 'X25519' }, true, ['deriveBits']) as Promise<CryptoKeyPair>;
}

/** A seal public key as `RunnerSealKey.publicKey` states it: raw, base64url. */
export async function exportSealPublicKey(publicKey: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await subtle().exportKey('raw', publicKey)));
}

/**
 * Checks a runner's seal key against its host key: `hostPublicKey` is the runner's Ed25519
 * key as the hub records it, SPKI DER in base64url. A client seals to a key only when this holds,
 * and the desktop also pins the host key on first use.
 */
export async function verifyRunnerSealKey(hostPublicKey: string, hostId: string, sealKey: RunnerSealKey): Promise<boolean> {
  try {
    if (!SEAL_KEY_ID.test(sealKey.keyId) || (await sealKeyIdOf(sealKey.publicKey)) !== sealKey.keyId) return false;
    const key = await subtle().importKey('spki', fromBase64Url(hostPublicKey), { name: 'Ed25519' }, false, ['verify']);
    return await subtle().verify({ name: 'Ed25519' }, key, fromBase64Url(sealKey.signature), sealKeySigningInput(hostId, sealKey.keyId, sealKey.publicKey));
  } catch {
    return false;
  }
}

/** Seals `plaintext` to a runner's seal key, bound to `context`. */
export async function sealValue(sealKey: Pick<RunnerSealKey, 'keyId' | 'publicKey'>, context: SealContext, plaintext: string): Promise<SealedValue> {
  if (context.keyId !== sealKey.keyId) throw new Error('The seal names another key.');
  const bytes = encoder.encode(plaintext);
  if (bytes.byteLength === 0 || bytes.byteLength > SEAL_PLAINTEXT_MAX_BYTES) throw new Error('There is nothing to seal, or too much.');
  const info = encodeSealContext(context);
  const { enc, ct } = await hpkeSealBase({ aead: SEAL_AEAD, recipientPublicKey: fromBase64Url(sealKey.publicKey), info, aad: info, plaintext: bytes });
  return { v: SEAL_VERSION, keyId: sealKey.keyId, challenge: context.challenge, enc: toBase64Url(enc), ct: toBase64Url(ct) };
}

/**
 * Opens a sealed value with the runner's private key, for the context the runner rebuilt from the
 * verified call. A value sealed for any other context, key or challenge fails; the runner refuses
 * it, without saying why to the sender beyond `INVALID`.
 */
export async function openSealedValue(privateKey: CryptoKey, recipientPublicKey: string, context: SealContext, sealed: SealedValue): Promise<string> {
  if (sealed.keyId !== context.keyId || sealed.challenge !== context.challenge) throw new Error('The seal answers another key or challenge.');
  const info = encodeSealContext(context);
  const plaintext = await hpkeOpenBase({
    aead: SEAL_AEAD, recipientPrivateKey: privateKey, recipientPublicKey: fromBase64Url(recipientPublicKey),
    enc: fromBase64Url(sealed.enc), info, aad: info, ciphertext: fromBase64Url(sealed.ct)
  });
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}

/** A new challenge: 24 random bytes, base64url. */
export function newSealChallenge(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(24)));
}

// --- HPKE base mode (RFC 9180), single shot: sequence number 0 ---

interface HpkeSealInput {
  aead: AeadId;
  recipientPublicKey: Bytes;
  info: Bytes;
  aad: Bytes;
  plaintext: Bytes;
  /** Tests only: the ephemeral key pair RFC 9180's vectors name, as PKCS #8 and raw public bytes. */
  ephemeral?: { privateKeyPkcs8: Bytes; publicKey: Bytes };
}

/** HPKE base mode's single-shot seal. Exported for RFC 9180's test vectors; Task Monki calls `sealValue`. */
export async function hpkeSealBase(input: HpkeSealInput): Promise<{ enc: Bytes; ct: Bytes }> {
  let ephemeralPrivate: CryptoKey;
  let enc: Bytes;
  if (input.ephemeral) {
    ephemeralPrivate = await subtle().importKey('pkcs8', input.ephemeral.privateKeyPkcs8, { name: 'X25519' }, false, ['deriveBits']);
    enc = input.ephemeral.publicKey;
  } else {
    const pair = await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair;
    ephemeralPrivate = pair.privateKey;
    enc = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  }
  const recipient = await subtle().importKey('raw', input.recipientPublicKey, { name: 'X25519' }, false, []);
  const dh = new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: recipient }, ephemeralPrivate, 256));
  const sharedSecret = await extractAndExpand(dh, concat(enc, input.recipientPublicKey));
  const { key, baseNonce } = await keySchedule(input.aead, sharedSecret, input.info);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: baseNonce, additionalData: input.aad }, key, input.plaintext));
  return { enc, ct };
}

/** HPKE base mode's single-shot open, the counterpart of `hpkeSealBase`. */
export async function hpkeOpenBase(input: {
  aead: AeadId;
  recipientPrivateKey: CryptoKey;
  recipientPublicKey: Bytes;
  enc: Bytes;
  info: Bytes;
  aad: Bytes;
  ciphertext: Bytes;
}): Promise<Bytes> {
  const ephemeral = await subtle().importKey('raw', input.enc, { name: 'X25519' }, false, []);
  const dh = new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: ephemeral }, input.recipientPrivateKey, 256));
  const sharedSecret = await extractAndExpand(dh, concat(input.enc, input.recipientPublicKey));
  const { key, baseNonce } = await keySchedule(input.aead, sharedSecret, input.info);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: baseNonce, additionalData: input.aad }, key, input.ciphertext));
}

/** An X25519 private key's PKCS #8 form from its 32 raw bytes (RFC 9180's vectors give raw keys). */
export function x25519Pkcs8(rawPrivateKey: Bytes): Bytes {
  if (rawPrivateKey.byteLength !== 32) throw new Error('An X25519 private key is 32 bytes.');
  return concat(X25519_PKCS8_PREFIX, rawPrivateKey);
}

/** DHKEM's ExtractAndExpand (RFC 9180, 4.1). */
async function extractAndExpand(dh: Bytes, kemContext: Bytes): Promise<Bytes> {
  const kemSuite = concat(encoder.encode('KEM'), i2osp(KEM_ID, 2));
  const eaePrk = await labeledExtract(kemSuite, new Uint8Array(0), 'eae_prk', dh);
  return labeledExpand(kemSuite, eaePrk, 'shared_secret', kemContext, N_SECRET);
}

/** KeySchedule in base mode, with no PSK (RFC 9180, 5.1). */
async function keySchedule(aead: AeadId, sharedSecret: Bytes, info: Bytes): Promise<{ key: CryptoKey; baseNonce: Bytes }> {
  const suite = concat(encoder.encode('HPKE'), i2osp(KEM_ID, 2), i2osp(KDF_ID, 2), i2osp(aead, 2));
  const empty = new Uint8Array(0);
  const pskIdHash = await labeledExtract(suite, empty, 'psk_id_hash', empty);
  const infoHash = await labeledExtract(suite, empty, 'info_hash', info);
  const context = concat(Uint8Array.of(MODE_BASE), pskIdHash, infoHash);
  const secret = await labeledExtract(suite, sharedSecret, 'secret', empty);
  const keyBytes = await labeledExpand(suite, secret, 'key', context, aead === 0x0002 ? 32 : 16);
  const baseNonce = await labeledExpand(suite, secret, 'base_nonce', context, N_NONCE);
  const key = await subtle().importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { key, baseNonce };
}

async function labeledExtract(suite: Bytes, salt: Bytes, label: string, ikm: Bytes): Promise<Bytes> {
  return hkdfExtract(salt, concat(encoder.encode('HPKE-v1'), suite, encoder.encode(label), ikm));
}

async function labeledExpand(suite: Bytes, prk: Bytes, label: string, info: Bytes, length: number): Promise<Bytes> {
  return hkdfExpand(prk, concat(i2osp(length, 2), encoder.encode('HPKE-v1'), suite, encoder.encode(label), info), length);
}

/** HKDF-Extract with SHA-256 (RFC 5869): an empty salt is 32 zero bytes. */
async function hkdfExtract(salt: Bytes, ikm: Bytes): Promise<Bytes> {
  return hmac(salt.byteLength === 0 ? new Uint8Array(32) : salt, ikm);
}

/** HKDF-Expand with SHA-256 (RFC 5869). */
async function hkdfExpand(prk: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const out = new Uint8Array(length);
  let previous = new Uint8Array(0);
  for (let filled = 0, counter = 1; filled < length; counter += 1) {
    previous = await hmac(prk, concat(previous, info, Uint8Array.of(counter)));
    out.set(previous.subarray(0, Math.min(previous.byteLength, length - filled)), filled);
    filled += previous.byteLength;
  }
  return out;
}

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const imported = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', imported, data));
}

function subtle(): SubtleCrypto {
  const value = globalThis.crypto?.subtle;
  if (!value) throw new Error('This environment has no WebCrypto.');
  return value;
}

function i2osp(value: number, length: number): Bytes {
  const out = new Uint8Array(length);
  for (let index = length - 1, rest = value; index >= 0; index -= 1, rest = Math.floor(rest / 256)) out[index] = rest % 256;
  return out;
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function hex(text: string): Bytes {
  const out = new Uint8Array(text.length / 2);
  for (let index = 0; index < out.length; index += 1) out[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16);
  return out;
}

function toHex(bytes: Bytes): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
