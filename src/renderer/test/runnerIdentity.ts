import {
  exportSealPublicKey,
  generateSealKeyPair,
  openSealedValue,
  sealKeyIdOf,
  sealKeySigningInput,
  type SealContext,
  type SealedValue,
  type SealPurpose
} from '../../shared/seal';
import type { DeclaredAgent } from '../../shared/host/hubLink';
import { toBase64Url } from '../../shared/host/validation';
import type { RunnerConnectionFactsWithKey } from '../api/runnerConnections';

/**
 * A runner's identity, for renderer tests: its Ed25519 host key, which the hub
 * records, and the X25519 seal key it signs. `open` is the runner's side: it opens a seal for the
 * context it rebuilds from the verified call (a key's, unless `purpose` says a code's), so a test
 * proves what a client sent only sealed.
 */
export interface TestRunnerIdentity {
  hostId: string;
  facts: RunnerConnectionFactsWithKey;
  open(sealed: SealedValue, context: Omit<SealContext, 'hostId' | 'keyId' | 'purpose'> & { purpose?: SealPurpose }): Promise<string>;
}

/**
 * Codex as a runner declares it for a person: their own ChatGPT plan, signed in by a device
 * code alone there, and OpenAI key.
 */
export const RUNNER_CODEX: DeclaredAgent = {
  id: 'codex', displayName: 'Codex', billing: { provider: 'OpenAI', plan: 'ChatGPT' },
  ways: [{ kind: 'chatgpt-plan', way: 'PLAN', signIn: ['DEVICE_CODE'], runner: true }, { kind: 'openai-key', way: 'KEY', runner: true }]
};

/** Claude as a runner declares it for a person: their own Claude plan and Anthropic key. */
export const RUNNER_CLAUDE: DeclaredAgent = {
  id: 'claude-agent-acp', displayName: 'Claude', billing: { provider: 'Anthropic', plan: 'Claude' },
  ways: [{ kind: 'claude-plan', way: 'PLAN', signIn: ['BROWSER'], runner: true }, { kind: 'anthropic-key', way: 'KEY', runner: true }]
};

export async function testRunnerIdentity(hostId: string): Promise<TestRunnerIdentity> {
  const host = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const hostPublicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', host.publicKey)));
  const seal = await generateSealKeyPair();
  const publicKey = await exportSealPublicKey(seal.publicKey);
  const keyId = await sealKeyIdOf(publicKey);
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, host.privateKey, sealKeySigningInput(hostId, keyId, publicKey))));
  return {
    hostId,
    facts: { personalKeys: 'AVAILABLE', sealKey: { keyId, publicKey, signature }, hostPublicKey, agents: [RUNNER_CODEX, RUNNER_CLAUDE] },
    open: (sealed, { purpose = 'connection-key', ...context }) => openSealedValue(seal.privateKey, publicKey, { purpose, hostId, keyId, ...context }, sealed)
  };
}
