import { describe, expect, it } from 'vitest';
import {
  encodeSealContext,
  exportSealPublicKey,
  generateSealKeyPair,
  hpkeOpenBase,
  hpkeSealBase,
  openSealedValue,
  sealKeyIdOf,
  sealKeySigningInput,
  sealValue,
  verifyRunnerSealKey,
  x25519Pkcs8,
  newSealChallenge,
  type SealContext
} from './seal';
import { toBase64Url } from './host/validation';

const hex = (text: string) => Uint8Array.from(text.match(/../gu)!.map((pair) => Number.parseInt(pair, 16)));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** RFC 9180, A.1.1: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, base mode, sequence 0. */
const A11 = {
  info: '4f6465206f6e2061204772656369616e2055726e',
  pkEm: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
  skEm: '52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736',
  pkRm: '3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d',
  skRm: '4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8',
  pt: '4265617574792069732074727574682c20747275746820626561757479',
  aad: '436f756e742d30',
  ct: 'f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a'
};

async function runnerKey() {
  const pair = await generateSealKeyPair();
  const publicKey = await exportSealPublicKey(pair.publicKey);
  return { pair, publicKey, keyId: await sealKeyIdOf(publicKey) };
}

function context(keyId: string, overrides: Partial<SealContext> = {}): SealContext {
  return { purpose: 'connection-key', hostId: 'host-1', keyId, personId: 'person-maya', connectionId: 'connection-1', challenge: newSealChallenge(), ...overrides };
}

describe('sealing a value to a runner', () => {
  it('matches RFC 9180 A.1.1 for the KEM, the key schedule and the first encryption', async () => {
    const sealed = await hpkeSealBase({
      aead: 0x0001, recipientPublicKey: hex(A11.pkRm), info: hex(A11.info), aad: hex(A11.aad), plaintext: hex(A11.pt),
      ephemeral: { privateKeyPkcs8: x25519Pkcs8(hex(A11.skEm)), publicKey: hex(A11.pkEm) }
    });
    expect(toHex(sealed.enc)).toBe(A11.pkEm);
    expect(toHex(sealed.ct)).toBe(A11.ct);
    const recipient = await crypto.subtle.importKey('pkcs8', x25519Pkcs8(hex(A11.skRm)), { name: 'X25519' }, false, ['deriveBits']);
    const opened = await hpkeOpenBase({ aead: 0x0001, recipientPrivateKey: recipient, recipientPublicKey: hex(A11.pkRm), enc: sealed.enc, info: hex(A11.info), aad: hex(A11.aad), ciphertext: sealed.ct });
    expect(toHex(opened)).toBe(A11.pt);
  });

  it('opens a key only for the person, connection, key and challenge it was sealed for', async () => {
    const runner = await runnerKey();
    const bound = context(runner.keyId);
    const sealed = await sealValue(runner, bound, 'sk-ant-test-key');
    expect(await openSealedValue(runner.pair.privateKey, runner.publicKey, bound, sealed)).toBe('sk-ant-test-key');
    for (const other of [{ personId: 'person-priya' }, { connectionId: 'connection-2' }, { hostId: 'host-2' }, { purpose: 'connection-code' as const }]) {
      await expect(openSealedValue(runner.pair.privateKey, runner.publicKey, { ...bound, ...other }, sealed)).rejects.toThrow();
    }
    await expect(openSealedValue(runner.pair.privateKey, runner.publicKey, { ...bound, challenge: newSealChallenge() }, sealed)).rejects.toThrow();
    const another = await runnerKey();
    await expect(openSealedValue(another.pair.privateKey, another.publicKey, { ...bound, keyId: another.keyId }, { ...sealed, keyId: another.keyId })).rejects.toThrow();
  });

  it('encodes its context canonically, so no two field splits read alike', () => {
    const left = encodeSealContext(context('0123456789abcdef', { hostId: 'ab', personId: 'c', challenge: 'x'.repeat(32) }));
    const right = encodeSealContext(context('0123456789abcdef', { hostId: 'a', personId: 'bc', challenge: 'x'.repeat(32) }));
    expect(toHex(left)).not.toBe(toHex(right));
  });

  it('trusts a seal key only with its runner host key\'s signature over the domain-separated input', async () => {
    const runner = await runnerKey();
    const host = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const hostPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', host.publicKey)));
    const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, host.privateKey, sealKeySigningInput('host-1', runner.keyId, runner.publicKey))));
    const sealKey = { keyId: runner.keyId, publicKey: runner.publicKey, signature };
    expect(await verifyRunnerSealKey(hostPublicKey, 'host-1', sealKey)).toBe(true);
    expect(await verifyRunnerSealKey(hostPublicKey, 'host-2', sealKey)).toBe(false);
    const other = await runnerKey();
    expect(await verifyRunnerSealKey(hostPublicKey, 'host-1', { ...sealKey, publicKey: other.publicKey })).toBe(false);
  });
});
