import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { version } from '../../../package.json';
import { createMessagePortHostTransport, isHostReconnected } from '../../renderer/api/hostTransports';
import type { AttachmentDraftSnapshot } from '../../shared/attachments';
import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import type { HostStatus } from '../../shared/host/desktopHost';
import { IPC_HOST_PORT_CHANNEL } from '../../shared/ipcChannels';
import { buildServerProgram } from '../../testSupport/serverProgram';
import { SSHD, startSshServer, type SshServer } from '../../testSupport/sshServer';
import { ServerLink, type PagePort } from './ServerLink';
import { isServerName } from './ssh';

/**
 * The app's side of a server, with the real `ssh`, relay and host, all on this machine. The `ssh` on the
 * PATH reads this test's own configuration, and nothing reads the person's.
 */
const TEST_MS = 60_000;
const systemPath = process.env.PATH;
let root: string;
let home: string;
let server: SshServer;
const links: ServerLink[] = [];
const programs: Array<ReturnType<typeof buildServerProgram>> = [];

describe.skipIf(!SSHD)('the link to a server', () => {
  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp('/tmp/tm-link-'));
    home = path.join(root, 'home');
    // The login shell of this server says something first, and its account has a home of its own.
    await program(path.join(root, 'enter'), `echo Welcome; HOME=${home} exec sh -c "$SSH_ORIGINAL_COMMAND"`);
    server = await startSshServer(root, path.join(root, 'enter'));
    await program(path.join(root, 'bin/ssh'), `exec /usr/bin/ssh -F ${root}/config "$@"`);
    process.env.PATH = `${root}/bin:${systemPath}`;
    await install(version);
    await config();
  }, TEST_MS);

  afterEach(async () => {
    for (const link of links.splice(0)) link.close();
    await config();
  });

  afterAll(async () => {
    process.env.PATH = systemPath;
    execFileSync('sh', ['-c', `HOME=${home} ${process.execPath} ${programs[0]!.relay} ${home}/.task-monki/server/data stop`]);
    server.close();
    for (const { remove } of programs) remove();
    await fs.rm(root, { recursive: true, force: true });
  }, TEST_MS);

  it('gives a page the host of the server, whose answers and bytes it reads as this computer\'s', async () => {
    const { link, states } = open();
    const page = openPage(link);
    expect(await page.call('getBoardSnapshot')).toMatchObject({ repositories: [], tasks: [] });
    const text = new TextEncoder().encode('Grüße, a line of many bytes.\n'.repeat(10_000));
    const { attachments: [staged] } = await page.call('stageTaskAttachmentBatch', {
      attachments: [{ clientToken: 'client-token-0001', displayName: 'a.txt', bytes: text.buffer }]
    }) as AttachmentDraftSnapshot;
    expect(staged).toMatchObject({ byteCount: text.byteLength, sha256: createHash('sha256').update(text).digest('hex') });
    expect(states()).toEqual(['starting', 'ready']);
  }, TEST_MS);

  it('carries nothing else, whatever the person\'s configuration asks for', async () => {
    const mark = path.join(root, 'local-command');
    await config([
      'LocalForward 42801 127.0.0.1:1', 'RemoteForward 42802 127.0.0.1:1', 'DynamicForward 42803', 'ForwardAgent yes', 'ForwardX11 yes',
      'RemoteCommand echo no', 'RequestTTY force', 'PermitLocalCommand yes', `LocalCommand touch ${mark}`, 'ControlMaster auto',
      `ControlPath ${root}/shared`, 'ControlPersist 60', 'SessionType none', 'StdinNull yes', 'ForkAfterAuthentication yes', 'LogLevel QUIET', 'EscapeChar ~'
    ]);
    const { link } = open();
    expect(await openPage(link).call('getBoardSnapshot')).toMatchObject({ tasks: [] });
    for (const port of [42801, 42802, 42803]) await expect(fetch(`http://127.0.0.1:${port}`), String(port)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    expect((await fs.readdir(root)).filter((name) => /^(shared|local-command)/u.test(name))).toEqual([]);
  }, TEST_MS);

  it('goes through the person\'s jump and proxy', async () => {
    await config(['ProxyJump the-jump']);
    await openPage(open().link).call('getBoardSnapshot');
    await config([`ProxyCommand /usr/bin/ssh -F ${root}/config -W %h:%p the-jump`]);
    await openPage(open().link).call('getBoardSnapshot');
  }, TEST_MS);

  it('returns by itself after a break, tells the page to read again, and sends no call twice', async () => {
    const { link, states } = open();
    const page = openPage(link);
    const before = await page.call('getAppSettings') as { theme: string };
    // The line stands still, then breaks, with a call on its way.
    server.signal('SIGSTOP', true);
    const lost = page.call('updateAppSettings', { theme: before.theme === 'dark' ? 'light' : 'dark' });
    server.signal('SIGKILL', true);
    await expect(lost).rejects.toMatchObject({ code: 'HOST_OFFLINE' });

    await vi.waitFor(() => expect(states()).toEqual(['starting', 'ready', 'restarting', 'ready']), 20_000);
    await vi.waitFor(() => expect(page.reconnected()).toBe(1), 5_000);
    expect(await page.call('getAppSettings')).toMatchObject({ theme: before.theme });
  }, TEST_MS);

  it('finds a dead line as the computer wakes, long before ssh does', async () => {
    const { link, states } = open();
    await openPage(link).call('getBoardSnapshot');
    link.wake();
    server.signal('SIGSTOP', true);
    const asleep = Date.now();
    link.wake();
    await vi.waitFor(() => expect(states()).toEqual(['starting', 'ready', 'restarting', 'ready']), 12_000);
    expect(Date.now() - asleep).toBeLessThan(10_000);
  }, TEST_MS);

  it.each([
    ['KEY_UNKNOWN', async () => { await fs.writeFile(path.join(root, 'nobody'), ''); return ['UserKnownHostsFile ' + path.join(root, 'nobody')]; }],
    ['KEY_CHANGED', async () => {
      const [host] = (await fs.readFile(path.join(root, 'known'), 'utf8')).split(' ');
      await fs.writeFile(path.join(root, 'other'), `${host} ${(await fs.readFile(path.join(root, 'key.pub'), 'utf8')).split(' ').slice(0, 2).join(' ')}\n`);
      return ['UserKnownHostsFile ' + path.join(root, 'other')];
    }],
    ['SIGN_IN', async () => ['User nobody-here']],
    ['SSH', async () => ['NoSuchOption yes']]
  ] as const)('waits for the person where only they can help: %s', async (failure, lines) => {
    await config(await lines());
    const { link, last } = open();
    await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', reason: 'SERVER', failure }), 20_000);
    // Their step was in a terminal, and they come back.
    await config();
    link.restart();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);
  }, TEST_MS);

  it('says what stands there instead of its own version', async () => {
    const { last } = open('0.0.1');
    await vi.waitFor(() => expect(last()).toMatchObject({ failure: 'NOT_INSTALLED', message: 'Task Monki is not installed on my-server.' }), 20_000);
    // The program of another version finds the host that runs.
    await install('99.0.0');
    const other = open('99.0.0');
    await vi.waitFor(() => expect(other.last()).toMatchObject({ failure: 'OTHER_VERSION' }), 20_000);
  }, TEST_MS);
});

describe.skipIf(!SSHD)('a server that nobody can trust', () => {
  let folder: string;
  beforeAll(async () => { folder = await fs.realpath(await fs.mkdtemp('/tmp/tm-hostile-')); });
  afterEach(() => {
    for (const link of links.splice(0)) link.close();
    process.env.PATH = systemPath;
  });
  afterAll(() => fs.rm(folder, { recursive: true, force: true }));

  /** A server that answers with what `script` does, in place of `ssh`. */
  async function hostile(script: string) {
    await fs.writeFile(path.join(folder, 'server.cjs'), `const say = (text) => process.stdout.write(text); const hello = '\\n@@task-monki ' + JSON.stringify({ version: ${JSON.stringify(version)} }) + '\\n';\n${script}`);
    await program(path.join(folder, 'ssh'), `exec ${process.execPath} ${folder}/server.cjs`);
    process.env.PATH = `${folder}:${systemPath}`;
    return open();
  }
  const HTTP = `const { Duplex } = require('node:stream'), http2 = require('node:http2');
    const serve = (onStream) => { const server = http2.createServer(); server.on('stream', onStream); say(hello); server.emit('connection', Duplex.from({ readable: process.stdin, writable: process.stdout })); };`;

  it.each([
    ['an endless text before its line', `const more = () => { while (process.stdout.write('x'.repeat(65536))); process.stdout.once('drain', more); }; more();`],
    ['a line that is no answer', `say('\\n@@task-monki [not json\\n'); setInterval(() => {}, 1000);`],
    ['another protocol than HTTP/2', `say(hello + 'HTTP/1.1 200 OK\\r\\n\\r\\n'.repeat(50)); setInterval(() => {}, 1000);`]
  ])('is not taken for a host: %s', async (_what, script) => {
    const { states } = await hostile(script);
    await vi.waitFor(() => expect(states()).toContain('restarting'), 10_000);
    expect(states()).not.toContain('ready');
  }, TEST_MS);

  it('loses the line with an endless frame, and the page is told', async () => {
    const { link, states } = await hostile(`${HTTP} const part = Buffer.alloc(1 << 20, 'x');
      serve((stream) => { stream.on('error', () => {}); stream.respond({ ':status': 200 }); stream.write('{"t":"welcome"}\\n');
        const more = () => { while (!stream.destroyed && stream.write(part)); if (!stream.destroyed) stream.once('drain', more); }; more(); });`);
    const page = openPage(link);
    await expect(page.call('getBoardSnapshot')).rejects.toMatchObject({ code: 'HOST_OFFLINE' });
    expect(states().slice(0, 3)).toEqual(['starting', 'ready', 'restarting']);
  }, TEST_MS);
});

it('takes a name as ssh does, and none that ssh could read as an option', () => {
  for (const name of ['my-server', 'me@10.0.0.4', 'dev.example.com', 'me@fe80::1']) expect(isServerName(name), name).toBe(true);
  for (const name of ['', '-oProxyCommand=touch x', '-lroot', 'a b', 'a;b', '$(touch x)', '`x`', 'a\nb', '@host', 'x'.repeat(300)]) expect(isServerName(name), name).toBe(false);
});

async function program(file: string, script: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

async function install(as: string): Promise<void> {
  const built = buildServerProgram(as);
  programs.push(built);
  await fs.mkdir(path.join(home, '.task-monki/server'), { recursive: true });
  await fs.symlink(built.folder, path.join(home, '.task-monki/server', as));
}

/** The person's configuration: their server with these lines more, and a machine to jump over. */
function config(lines: readonly string[] = []): Promise<void> {
  return fs.writeFile(path.join(root, 'config'), server.config('my-server', ...lines) + server.config('the-jump'));
}

function open(as = version) {
  const seen: HostStatus[] = [];
  const link: ServerLink = new ServerLink({
    name: 'my-server', version: as, onStatus: (status) => {
      seen.push(status);
      for (const listener of pages.get(link) ?? []) listener(status);
    }
  });
  links.push(link);
  link.restart();
  return { link, states: () => ['starting', ...seen.map((status) => status.state)], last: () => seen.at(-1) };
}

const pages = new WeakMap<ServerLink, Set<(status: HostStatus) => void>>();

/** The page's own transport over the link, as main and the preload join them. */
function openPage(link: ServerLink) {
  const receivers: Array<(event: MessageEvent) => void> = [];
  const win = { addEventListener: (_type: string, listener: (event: MessageEvent) => void) => receivers.push(listener) } as unknown as Window;
  const listeners = pages.get(link) ?? new Set();
  pages.set(link, listeners);
  const transport = createMessagePortHostTransport({
    connectHost: async (request: number) => {
      const { port1, port2 } = new MessageChannel();
      const port = port1 as unknown as { on(event: string, listener: (value?: unknown) => void): void };
      const joined = link.connect({
        on: (event: 'message' | 'close', listener: (event: { data: unknown }) => void) => port.on(event, (data) => listener({ data })),
        postMessage: (message: unknown) => port1.postMessage(message), start: () => port1.start(), close: () => port1.close()
      } as PagePort);
      if (joined) setTimeout(() => {
        for (const receive of receivers) receive({ source: win, data: { type: IPC_HOST_PORT_CHANNEL, request, lines: true }, ports: [port2] } as unknown as MessageEvent);
      });
      return link.status();
    },
    onHostStatus: (listener: (status: HostStatus) => void) => (listeners.add(listener), () => listeners.delete(listener))
  } as unknown as TaskMonkiDesktopBridge, win);
  let reconnected = 0;
  transport.onEvent((event) => { if (isHostReconnected(event)) reconnected += 1; });
  return { call: (op: string, input?: unknown) => transport.call(op, input), reconnected: () => reconnected };
}
