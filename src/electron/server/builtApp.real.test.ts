import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import type { HostOperations } from '../../shared/host/operations';
import { SSHD, startSshServer } from '../../testSupport/sshServer';

/**
 * The built app with the host of a server, both on this machine, as a person uses them: `npm run
 * verify:own-server` after `npm run build`. It starts a real preview there and presses the app's own Open.
 *
 * Only a press may open an address that a server names. Here the preview itself holds the port that the app
 * would listen on, so a press that gets through ends in the sentence about a taken port, and anything
 * else ends in nothing. The way into the browser needs two machines.
 */
const STEP_MS = 60_000;
/** Main has answered long before. */
const QUIET_MS = 1_000;
const TASK = 'Show the shop';

it.skipIf(!process.env.TASK_MONKI_BUILT_APP || !SSHD)('opens an address of a server only for a press, and one for each', async () => {
  const repository = process.cwd();
  const { version } = JSON.parse(await fs.readFile('package.json', 'utf8')) as { version: string };
  // Not in the system's temporary folder: the host's socket needs a short path.
  const root = await fs.realpath(await fs.mkdtemp('/tmp/tm-own-server-'));
  const file = (...parts: string[]) => path.join(root, ...parts);
  const script = async (target: string, text: string) => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  };
  await script(file('enter'), `HOME=${file('server')} exec sh -c "$SSH_ORIGINAL_COMMAND"`);
  const server = await startSshServer(root, file('enter'));
  await fs.writeFile(file('config'), server.config('my-server'));
  // The app finds the `ssh` of its own home first, which reads this check's configuration and nobody's keys.
  await script(file('home/.local/bin/ssh'), `exec /usr/bin/ssh -F ${file('config')} "$@"`);
  const program = file('server/.task-monki/server', version);
  await fs.mkdir(program, { recursive: true });
  await fs.symlink(repository, path.join(program, 'app'));
  await fs.symlink(process.execPath, path.join(program, 'node'));
  await fs.mkdir(file('server/shop'));
  await fs.writeFile(file('server/shop/server.cjs'), 'require("http").createServer((q, r) => r.end("the shop")).listen(Number(process.env.PORT), "127.0.0.1");');
  await fs.writeFile(file('server/shop/preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'] }));
  for (const args of [['init', '-q', '--initial-branch=main'], ['add', '.'], ['commit', '-q', '-m', 'First']]) {
    execFileSync('git', ['-c', 'user.name=Check', '-c', 'user.email=check@example.invalid', ...args], { cwd: file('server/shop') });
  }

  let app: ChildProcess | undefined;
  let output = '';
  try {
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
    // A scratch home has no login keychain: the mock one keeps macOS from asking for one.
    app = spawn(String(createRequire(import.meta.url)('electron')), ['.', `--user-data-dir=${file('profile')}`, '--remote-debugging-port=0', '--use-mock-keychain'],
      { env: { ...env, HOME: file('home'), TASK_MONKI_CHECK_HIDDEN_WINDOW: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [app.stdout!, app.stderr!]) stream.on('data', (chunk) => { output += chunk; });
    const devTools = await until('the app to start', async () => /DevTools listening on ws:\/\/([\d.:]+)\//u.exec(output)?.[1]);
    const page = await openPage(devTools);

    await page.until('this computer', ({ host }) => host.getBoardSnapshot().then(({ tasks }) => tasks.length === 0));
    await page.run(({ desktop }) => desktop.servers.add('my-server'));
    await page.until('the server', ({ desktop, host }) => Boolean(desktop.server) && host.getBoardSnapshot().then(() => true));
    const taskId = await page.run(async ({ host }, folder: string, title: string) => {
      await host.updateAppSettings({ firstLaunchSetupCompleted: true });
      const { id: repositoryId } = await host.addRepository(folder);
      const { id } = await host.createTask({ title, prompt: title, repositoryId });
      const plan = await host.inspectWorktreePreparation({ taskId: id });
      const base = plan.mode === 'CREATE' ? plan.bases.find(({ current }) => current) : undefined;
      await host.prepareWorktree({ taskId: id, intent: 'CREATE', expectedBaseSha: base!.sha, ...(base!.refName ? { baseRef: base!.refName } : {}) });
      await host.startApplicationPreview({ taskId: id });
      return id;
    }, file('server/shop'), TASK);
    const attemptId = await page.until('the preview to ask', ({ host }, id: string) => host.getApplicationPreview({ taskId: id }).then(({ approval }) => approval?.attemptId), taskId);
    await page.run(({ host }, id: string, attempt: string) => host.approveApplicationPreview({ taskId: id, attemptId: attempt }).then(() => true), taskId, attemptId);
    const url = await page.until('the preview to run', ({ host }, id: string) => host.getApplicationPreview({ taskId: id }).then(({ status }) => status?.active && status.url), taskId);
    const port = new URL(url).port;

    const said = async (step: () => Promise<unknown>) => {
      const from = output.length;
      await step();
      await delay(QUIET_MS);
      return output.slice(from).split('\n').filter((line) => /^Hidden window|could not be opened/u.test(line)).join('\n');
    };
    const byItself = () => page.run((_app, address: string) => void window.open(address, '_blank'), url);
    // The page loads anew, so no press of before counts.
    await page.run(() => window.location.reload());
    await page.until('the task', (_app, title: string) => document.querySelector(`button[aria-label="Open ${title}"]`) !== null, TASK);
    expect(await said(byItself), 'without a press').toBe('');

    await page.press(`Open ${TASK}`);
    await page.press('Preview', 'tab');
    const pressed = await said(() => page.press('Open app'));
    expect(pressed, 'the app\'s own Open').toContain(`Port ${port} is in use on this computer.`);
    expect(await said(byItself), 'a second address for one press').toBe('');
  } catch (error) {
    process.stderr.write(`${output.slice(-4_000)}\n`);
    throw error;
  } finally {
    if (app && app.exitCode === null) {
      const ended = once(app, 'exit');
      app.kill('SIGTERM');
      await Promise.race([ended, delay(20_000).then(() => app!.kill('SIGKILL'))]);
    }
    execFileSync(process.execPath, [path.join(repository, 'dist-electron/host/server/relay.js'), file('server/.task-monki/server/data'), 'stop'], { env: { ...process.env, HOME: file('server') } });
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 180_000);

async function until<T>(what: string, look: () => Promise<T | undefined | null | false | ''>): Promise<T> {
  const deadline = Date.now() + STEP_MS;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`Waited too long for ${what}.`);
    await delay(100);
  }
}

/** What the app's page offers a check. */
interface AppPage { host: HostOperations; desktop: TaskMonkiDesktopBridge }
/** Runs in the page, with its arguments as JSON. */
type InPage<A extends unknown[], T> = (app: AppPage, ...args: A) => T | Promise<T>;

/** The app's window over its DevTools: it reads the page, and presses as a mouse does. */
async function openPage(devTools: string) {
  const target = await until('the window', async () => ((await (await fetch(`http://${devTools}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>)
    .find(({ type, url }) => type === 'page' && url.includes('index.html')));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map<number, (result: Record<string, any>) => void>();
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(String(data)) as { id?: number; result?: Record<string, any> };
    if (answer.id !== undefined) waiting.get(answer.id)?.(answer.result ?? {});
  };
  let last = 0;
  const send = (method: string, params: object) => new Promise<Record<string, any>>((resolve) => {
    waiting.set(++last, resolve);
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  // Wide at every zoom, whatever screen the computer has: the work of a task stands beside its chat then.
  await send('Emulation.setDeviceMetricsOverride', { width: 2600, height: 1500, deviceScaleFactor: 0, mobile: false });
  const run = async <A extends unknown[], T>(read: InPage<A, T>, ...args: A): Promise<T> => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(${String(read)})({ host: window.taskMonkiHost, desktop: window.taskMonkiDesktop }, ...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'The page failed.');
    return result?.value as T;
  };
  return {
    run,
    /** A page that loads anew fails a read, which is then asked again. */
    until: <A extends unknown[], T>(what: string, read: InPage<A, T>, ...args: A) => until(what, () => run(read, ...args).catch(() => undefined)) as Promise<NonNullable<T>>,
    async press(name: string, role = 'button') {
      const at = await until(`${role} "${name}"`, () => run((_app, label: string, kind: string) => {
        const found = [...document.querySelectorAll<HTMLElement>(kind === 'button' ? 'button' : `[role=${kind}]`)].find((item) => (item.getAttribute('aria-label') ?? item.innerText.trim()) === label);
        if (!found) return undefined;
        found.scrollIntoView({ block: 'center' });
        const box = found.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }, name, role));
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    }
  };
}
