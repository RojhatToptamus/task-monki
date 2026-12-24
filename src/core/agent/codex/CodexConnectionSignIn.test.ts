import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexConnectionSignIn } from './CodexConnectionSignIn';
import type { CodexRpcClient } from './CodexRpcClient';

describe('Codex connection sign-in', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // A sign-in sets no time of its own: the connection service's timer cancels it and returns the
  // connection to its previous state. A cancel still ends Codex's login.
  it('never ends by its own time, and a cancel ends Codex\'s login', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const requests: Array<{ method: string; params: unknown }> = [];
    const client = {
      events: new EventEmitter(),
      whenClosed: () => new Promise<Error>(() => undefined),
      request: async (method: string, params: unknown) => {
        requests.push({ method, params });
        return method === 'account/login/start'
          ? { type: 'chatgptDeviceCode', loginId: 'login-1', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' }
          : { status: 'canceled' };
      }
    } as unknown as CodexRpcClient;
    const signIn = await CodexConnectionSignIn.start({
      client,
      method: 'DEVICE_CODE',
      readAccount: async () => ({ signedIn: false }),
      now: () => Date.parse('2026-11-20T12:00:00.000Z')
    });
    const steps: unknown[] = [];
    signIn.onStep((step) => steps.push(step));
    expect(steps).toEqual([{
      kind: 'DEVICE_CODE',
      url: 'https://auth.openai.com/codex/device',
      code: 'ABCD-1234',
      expiresAt: '2026-11-20T12:15:00.000Z'
    }]);
    let ended = false;
    void signIn.done.then(() => {
      ended = true;
    });

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(ended).toBe(false);

    await signIn.cancel();
    await expect(signIn.done).resolves.toMatchObject({ ok: false, code: 'SIGN_IN_FAILED' });
    expect(requests.map((request) => request.method)).toEqual(['account/login/start', 'account/login/cancel']);
    expect(requests[1]!.params).toEqual({ loginId: 'login-1' });
  });
});
