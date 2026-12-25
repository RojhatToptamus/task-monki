import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectionSignInStep } from '../../../shared/connections';
import type { AgentConnectionLaunch } from '../AgentRuntimeAdapter';
import { AppEventBus } from '../../runner/AppEventBus';
import { openTestPersistence } from '../../../testSupport/persistenceFixture';
import { testDirectory } from '../../../testSupport/testDirectory';
import { AcpRuntimeAdapter } from './AcpRuntimeAdapter';
import { GROK_ACP_PROFILE, GROK_CONNECTION_LAUNCH, type AcpRuntimeProfile } from './AcpRuntimeProfiles';
import { accountHashOf } from './AcpConnectionAccounts';

const EMAIL = 'person@example.test';
const SIGN_IN_ADDRESS = 'https://accounts.example.test/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3Dan-invented-challenge%26surface%3Dgrok-build&force_authkit=1';

/**
 * A stand-in for Grok Build's sign-in commands (2.0.25): `login` prints an address on stderr and,
 * once approved (a file the test writes), keeps the sign-in in `$GROK_HOME/auth.json`; `models`
 * names the account on its first line, and ends with 0 signed out too; `logout` removes it.
 */
const GROK_CLI = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const [logPath, ...args] = process.argv.slice(2).filter((arg) => arg !== '--no-auto-update');
const home = process.env.GROK_HOME;
const auth = path.join(home, 'auth.json');
fs.appendFileSync(logPath, JSON.stringify({ args, home, userHome: require('node:os').homedir(), key: process.env.XAI_API_KEY ?? null, noBrowser: process.env.NO_OPEN_BROWSER ?? null }) + '\n');
if (args[0] === 'models') {
  const line = fs.existsSync(auth) ? 'You are logged in with ' + JSON.parse(fs.readFileSync(auth, 'utf8')).email + '.' : 'You are not authenticated.';
  process.stdout.write(line + '\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n');
  process.exit(0);
}
if (args[0] === 'logout') {
  fs.rmSync(auth, { force: true });
  process.exit(0);
}
if (args[0] === 'login' && args.length === 1) {
  process.stderr.write('Open this URL in a browser to sign in:\n\n  ' + ${JSON.stringify(SIGN_IN_ADDRESS)} + '\n\nWaiting for the sign-in to finish...\n');
  const wait = setInterval(() => {
    if (!fs.existsSync(path.join(home, '.approved'))) return;
    clearInterval(wait);
    fs.writeFileSync(auth, JSON.stringify({ email: ${JSON.stringify(EMAIL)} }), { mode: 0o600 });
    process.exit(0);
  }, 20);
  return;
}
process.exit(2);
`;

interface CliRun {
  args: string[];
  home: string;
  userHome?: string;
  key: string | null;
  noBrowser: string | null;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A profile's connection support over a stand-in CLI, on a host with credentials of its own. */
async function commandFixture(input: {
  profile: AcpRuntimeProfile;
  cli: string;
  plan: { connectionId: string; kind: string };
  key: { connectionId: string; kind: string; value: string };
  host: Record<string, string>;
}) {
  const directory = await testDirectory('task-monki-acp-command-sign-in-');
  const script = path.join(directory, 'cli.cjs');
  const logPath = path.join(directory, 'cli.jsonl');
  await fs.writeFile(script, `(() => {${input.cli}})();\n`, { mode: 0o600 });
  const hostHome = path.join(directory, 'host-home');
  await fs.mkdir(hostHome);
  const persistence = await openTestPersistence(path.join(directory, 'store'));
  const plan: AgentConnectionLaunch = { ...input.plan, home: path.join(directory, 'connections', input.plan.connectionId) };
  const key: AgentConnectionLaunch = {
    connectionId: input.key.connectionId, kind: input.key.kind, home: path.join(directory, 'connections', input.key.connectionId),
    readKey: async () => input.key.value
  };
  await fs.mkdir(plan.home!, { recursive: true });
  await fs.mkdir(key.home!, { recursive: true });
  const adapter = new AcpRuntimeAdapter(persistence.taskRuntime, persistence.agentRuntime, new AppEventBus(), input.profile, {
    cwd: directory,
    environment: { PATH: process.env.PATH ?? '', HOME: hostHome, ...input.host },
    requestTimeoutMs: 5_000,
    signInTimeoutMs: 20_000,
    connectionResolver: async (connectionId) => [plan, key].find((launch) => launch.connectionId === connectionId),
    runtimeResolver: async () => ({
      executable: process.execPath,
      version: '2.0.9-test',
      launchPrefixArgv: [script, logPath],
      diagnostics: {
        selectedExecutable: process.execPath,
        selectedSource: 'test',
        selectedLaunchArgv: [script, logPath],
        requiredCapabilities: ['ACP protocolVersion=1'],
        probes: []
      }
    })
  });
  cleanups.push(async () => {
    await adapter.shutdown().catch(() => undefined);
    await persistence.close();
  });
  const runs = async (): Promise<CliRun[]> =>
    (await fs.readFile(logPath, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as CliRun);
  return { adapter, support: adapter.connections!, plan, key, hostHome, runs };
}

/** A model list that takes one key, and answers 500 while `down`. */
async function modelList(acceptedKey: string) {
  const state = { down: false, keys: [] as string[] };
  const server = http.createServer((request, response) => {
    const key = (request.headers.authorization ?? '').replace(/^Bearer /u, '');
    state.keys.push(key);
    response.writeHead(state.down ? 500 : key === acceptedKey ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify(key === acceptedKey ? { object: 'list', data: [{ id: 'grok-4.7' }] } : { error: 'no' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/models`, state };
}

/** The Grok profile over its stand-in, its key checked by `list`, on a host with its own xAI key and endpoint. */
const grokFixture = (list: string, key: string) => commandFixture({
  profile: { ...GROK_ACP_PROFILE, connections: { ...GROK_ACP_PROFILE.connections!, launch: { ...GROK_CONNECTION_LAUNCH, keyCheck: { modelList: list } } } },
  cli: GROK_CLI,
  plan: { connectionId: 'conn-grok', kind: 'grok-plan' },
  key: { connectionId: 'conn-xai-key', kind: 'xai-key', value: key },
  host: { XAI_API_KEY: 'host-xai-key', XAI_BASE_URL: 'https://proxy.example.invalid', GROK_HOME: '/host-grok' }
});

describe("a Grok connection's browser sign-in, account and key", () => {
  // A Grok plan never signs in or reads its account in the person's own Grok home or on their xAI
  // key.
  it('signs a plan in in the browser, in its own GROK_HOME alone', async () => {
    const list = await modelList('task-monki-test-xai-key');
    const { support, plan, hostHome, runs } = await grokFixture(list.url, 'task-monki-test-xai-key');
    expect(await support.readAccount(plan)).toEqual({ signedIn: false });
    await expect(support.startSignIn(plan, 'DEVICE_CODE')).rejects.toThrow(/no device code/u);

    const signIn = await support.startSignIn(plan, 'BROWSER');
    const step = await new Promise<ConnectionSignInStep>((resolve) => signIn.onStep(resolve));
    expect(step).toEqual({ kind: 'BROWSER', url: SIGN_IN_ADDRESS });
    await fs.writeFile(path.join(plan.home!, '.approved'), '');
    expect(await signIn.done).toEqual({ ok: true, account: { label: EMAIL }, accountHash: accountHashOf(EMAIL) });

    await support.signOut(plan);
    expect(await support.readAccount(plan)).toEqual({ signedIn: false });
    const planRuns = (await runs()).filter((run) => run.home === plan.home);
    expect(planRuns.map((run) => run.args[0])).toEqual(['models', 'login', 'models', 'logout', 'models']);
    // Task Monki opens the page, so Grok must not open it too.
    expect(planRuns[1]!.noBrowser).toBe('1');
    // Every command's home is the connection's folder, never the person's: what Grok reads of HOME is its own.
    for (const run of planRuns) expect(run).toMatchObject({ key: null, userHome: plan.home });
    expect(await fs.readdir(hostHome)).toEqual([]);
    expect(list.state.keys).toEqual([]);
  }, 40_000);

  it("checks a key by xAI's model list: refused on 401, kept when the list cannot answer", async () => {
    const list = await modelList('task-monki-test-xai-key');
    const good = await grokFixture(list.url, 'task-monki-test-xai-key');
    expect(await good.support.readAccount(good.key)).toEqual({ signedIn: true });
    const refused = await grokFixture(list.url, 'task-monki-test-other-key');
    expect(await refused.support.readAccount(refused.key)).toEqual({ signedIn: false });
    list.state.down = true;
    expect(await refused.support.readAccount(refused.key)).toEqual({ signedIn: true });
    expect(list.state.keys).toEqual(['task-monki-test-xai-key', 'task-monki-test-other-key', 'task-monki-test-other-key']);
    expect([...await good.runs(), ...await refused.runs()]).toEqual([]);
  }, 40_000);
});
