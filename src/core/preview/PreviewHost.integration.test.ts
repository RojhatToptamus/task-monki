import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuthorizationRequest } from 'previewhost';
import { afterEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { PreviewFailure } from './PreviewFailure';
import { openPreviewHost, servePreviewHost, type PreviewHost, type PreviewHostChannel } from './PreviewHost';

/**
 * Two ends of a channel in this process, each message through JSON as a process's IPC carries it,
 * every message the host sends kept in `fromHost`.
 */
function channelPair() {
  const parent = new EventEmitter();
  const child = new EventEmitter();
  const fromHost: string[] = [];
  const deliver = (target: EventEmitter, message: unknown, record?: string[]) => {
    const text = JSON.stringify(message);
    record?.push(text);
    setImmediate(() => target.emit('message', JSON.parse(text)));
  };
  // The host's process ends (the parent sees its channel close), or the parent goes away (the host does).
  const hostEnded = () => parent.emit('exit');
  const parentGone = () => child.emit('exit');
  return {
    parent: { send: (message: unknown) => deliver(child, message), on: (event: string, listener: (...args: unknown[]) => void) => parent.on(event, listener) } as PreviewHostChannel,
    child: { send: (message: unknown) => deliver(parent, message, fromHost), on: (event: string, listener: (...args: unknown[]) => void) => child.on(event, listener) } as PreviewHostChannel,
    fromHost,
    hostEnded,
    parentGone
  };
}

describe('a preview host over a channel', () => {
  const opened: PreviewHost[] = [];
  afterEach(async () => {
    for (const host of opened.splice(0)) await host.close();
  });

  async function open(authorize: (request: AuthorizationRequest) => Promise<boolean> = async () => true) {
    const root = await testDirectory('preview-host');
    const site = path.join(root, 'site');
    await fs.mkdir(site);
    await fs.writeFile(path.join(site, 'index.html'), '<h1>served by the host</h1>');
    const channels = channelPair();
    let exited = false;
    servePreviewHost(channels.child, () => { exited = true; channels.hostEnded(); });
    const host = await openPreviewHost(channels.parent, { allowedRoots: [site], keystoreDirectory: path.join(root, 'secrets'), stateDirectory: path.join(root, 'state') }, authorize);
    opened.push(host);
    return { host, site, channels, exited: () => exited };
  }

  it('starts and serves a preview, and asks Task Monki\'s authorization across the channel with a live signal', async () => {
    const asked: Array<{ operation: string; name?: string; signal: boolean }> = [];
    const { host, site } = await open(async (request) => {
      asked.push({ operation: request.operation, name: 'spec' in request ? request.spec?.name : undefined, signal: request.signal instanceof AbortSignal && !request.signal.aborted });
      return true;
    });
    const started = await host.start({ name: 'page', type: 'static', directory: site });
    const ready = await host.wait('page', started.candidate!.id);
    expect(ready.state).toBe('ready');
    expect(await (await fetch(ready.url!)).text()).toContain('served by the host');
    expect(await host.sourceRoots()).toEqual([await fs.realpath(site)]);
    expect(asked).toEqual([{ operation: 'start', name: 'page', signal: true }]);
  });

  it('keeps a refusal\'s code, and never sends the keystore\'s password or a secret back', async () => {
    const { host, channels } = await open();
    const password = 'correct-horse-battery-staple-9f3c';
    expect((await host.keystore.unlock({ password, create: true, confirmation: password })).state).toBe('unlocked');
    await host.keystore.lock();
    const wrong = `${password}-wrong`;
    const refused = await host.keystore.unlock({ password: wrong }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PreviewFailure);
    expect((refused as PreviewFailure).code).toBe('SECRET_STORE_UNAVAILABLE');
    expect((refused as Error).message).not.toContain(password);
    await host.keystore.unlock({ password });
    const secret = 'stored-secret-value-41ab';
    await host.keystore.set('user', 'repo-one-token', secret);
    expect(await host.keystore.has('user', 'repo-one-token')).toBe(true);
    expect(channels.fromHost.join('\n')).not.toMatch(new RegExp(`${password}|${secret}`));
  });

  it('closes its runtime and ends when its parent goes away, and the parent\'s calls then reject', async () => {
    const { host, channels, exited } = await open();
    channels.parentGone();
    await host.ended;
    await expect(host.list()).rejects.toThrow('The preview host ended.');
    await expect.poll(exited).toBe(true);
  });
});
