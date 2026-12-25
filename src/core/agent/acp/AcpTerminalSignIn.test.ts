import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { ConnectionSignInStep } from '../../../shared/connections';
import { TerminalSignIn } from './AcpTerminalSignIn';

describe('a browser sign-in', () => {
  // Half an address opens the wrong page, and it opens once.
  it('says the address once its line is whole, on stderr too, and nothing else of what follows', async () => {
    const pieces = ['Open this URL in a browser to sign in:\n\n  https://accounts.example.test/login?red', 'irect_uri=%2Fdone&force=1', '\n\nWaiting for the sign-in to finish...\n', 'See https://docs.example.test/help\n'];
    const child = spawn(process.execPath, ['-e', `const pieces = ${JSON.stringify(pieces)}; let at = 0;
const next = () => { if (at < pieces.length) { process.stderr.write(pieces[at++]); setTimeout(next, 20); } else process.exit(0); };
next();`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const signIn = new TerminalSignIn(child, async () => ({ ok: true }), { name: 'Grok', method: 'BROWSER', timeoutMs: 60_000 });
    const seen: ConnectionSignInStep[] = [];
    signIn.onStep((step) => seen.push(step));
    expect(await signIn.done).toEqual({ ok: true });
    expect(seen).toEqual([{ kind: 'BROWSER', url: 'https://accounts.example.test/login?redirect_uri=%2Fdone&force=1' }]);
  });
});
