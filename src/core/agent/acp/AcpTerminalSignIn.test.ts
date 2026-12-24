import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { ConnectionSignInStep } from '../../../shared/connections';
import { TerminalSignIn } from './AcpTerminalSignIn';

/** A CLI's device-code sign-in as a child that prints `lines`, each written by itself, then waits to be stopped. */
function printing(stream: 'stdout' | 'stderr', lines: readonly string[]): ChildProcessWithoutNullStreams {
  const source = `const lines = ${JSON.stringify(lines)}; let at = 0;
const next = () => { if (at < lines.length) { process.${stream}.write(lines[at++]); setTimeout(next, 5); } };
next(); setInterval(() => undefined, 1000);`;
  return spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'pipe'] });
}

const steps = (signIn: TerminalSignIn) => {
  const seen: ConnectionSignInStep[] = [];
  signIn.onStep((step) => seen.push(step));
  return seen;
};

describe('a device-code sign-in', () => {
  // The code is said once its line is whole, on either stream, and no other word of the CLI's is
  // taken for it.
  it('says the address and the code on a line of its own after it, once each line is whole', async () => {
    const child = printing('stderr', [
      'To sign in, open this URL in your browser:\n  https://accounts.example.test/device',
      '\nThen enter this code:\n  ABCD-',
      'EFGH\nWaiting for authorization...\n'
    ]);
    const signIn = new TerminalSignIn(child, async () => ({ ok: true }), { name: 'Grok', method: 'DEVICE_CODE', timeoutMs: 60_000 });
    const seen = steps(signIn);
    await expect.poll(() => seen.length).toBe(1);
    expect(seen[0]).toMatchObject({ kind: 'DEVICE_CODE', url: 'https://accounts.example.test/device', code: 'ABCD-EFGH' });
    expect(Date.parse((seen[0] as { expiresAt: string }).expiresAt)).toBeGreaterThan(Date.now());
    await signIn.cancel();
    expect(await signIn.done).toMatchObject({ ok: false, code: 'SIGN_IN_FAILED' });
  });

  it('takes no code from a sentence', async () => {
    const child = printing('stdout', ['Open https://accounts.example.test/device\n', 'Waiting for authorization...\n', 'Only continue with a code you requested.\n']);
    const signIn = new TerminalSignIn(child, async () => ({ ok: true }), { name: 'Grok', method: 'DEVICE_CODE', timeoutMs: 60_000 });
    const seen = steps(signIn);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toEqual([]);
    await signIn.cancel();
  });
});
