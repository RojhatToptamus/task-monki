import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeNodeExecutable } from '../../../testSupport/fakeExecutable';
import { testDirectory } from '../../../testSupport/testDirectory';
import {
  CodexRuntimeResolutionError,
  discoverCodexRuntimeCandidates,
  probeCodexVersion,
  resolveCodexRuntime,
  TASK_MONKI_CODEX_BIN_ENV
} from './CodexRuntimeResolver';

describe('Codex runtime resolution', () => {
  it('forwards CODEX_HOME through the explicit Codex discovery contract', async () => {
    const directory = await testDirectory('task-monki-codex-environment-');
    const codexHome = path.join(directory, 'codex-home');
    const executable = await writeNodeExecutable(
      directory,
      'codex',
      [
        `if (process.env.CODEX_HOME !== ${JSON.stringify(codexHome)}) process.exit(12);`,
        "process.stdout.write('codex-cli 0.141.0\\n');"
      ].join('\n')
    );

    await expect(
      probeCodexVersion(executable, directory, {
        PATH: process.env.PATH,
        CODEX_HOME: codexHome,
        XAI_API_KEY: 'must-not-pass'
      })
    ).resolves.toBe('0.141.0');
  });

  it('discovers PATH, app bundle, and VS Code extension candidates in order where none is named', async () => {
    const dir = await testDirectory('task-monki-codex-discover-');
    const pathCandidate = await writeFakeCodex(path.join(dir, 'path'), 'codex');
    const app = await writeFakeCodex(
      path.join(dir, 'Codex.app', 'Contents', 'Resources'),
      'codex'
    );
    const extension = await writeFakeCodex(
      path.join(
        dir,
        'extensions',
        'openai.chatgpt-26.5623.61825-darwin-arm64',
        'bin',
        'macos-aarch64'
      ),
      'codex'
    );

    const candidates = await discoverCodexRuntimeCandidates({
      cwd: dir,
      environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: '' },
      pathEntries: [path.dirname(pathCandidate)],
      appBundleCandidates: [app],
      extensionRoots: [path.join(dir, 'extensions')]
    });

    expect(candidates.map((candidate) => [candidate.source, candidate.executable])).toEqual([
      ['path', pathCandidate],
      ['codex-app-bundle', app],
      ['vscode-extension-bundle', extension]
    ]);
  });

  // With a Codex named in settings or TASK_MONKI_CODEX_BIN, no Codex on PATH, in an app bundle or
  // in an editor extension runs, not even for its version: a launch that pins a stand-in never runs
  // the machine's real Codex.
  it('discovers and probes only the named Codex, never one it could find', async () => {
    const dir = await testDirectory('task-monki-codex-named-');
    const config = await writeFakeCodex(path.join(dir, 'config'), 'codex');
    const env = await writeFakeCodex(path.join(dir, 'env'), 'codex');
    // Each other Codex records any run of it.
    const ran = path.join(dir, 'found-runs.log');
    const found = (folder: string) => writeNodeExecutable(folder, 'codex',
      `require('node:fs').appendFileSync(${JSON.stringify(ran)}, ${JSON.stringify(folder)} + ' ' + process.argv.slice(2).join(' ') + '\\n'); process.exit(1);`);
    const onPath = await found(path.join(dir, 'path'));
    const app = await found(path.join(dir, 'Codex.app', 'Contents', 'Resources'));
    await found(path.join(dir, 'extensions', 'openai.chatgpt-26.5623.61825-darwin-arm64', 'bin', 'macos-aarch64'));
    const elsewhere = {
      pathEntries: [path.dirname(onPath)], appBundleCandidates: [app], extensionRoots: [path.join(dir, 'extensions')]
    };

    const named = await discoverCodexRuntimeCandidates({
      executable: config, cwd: dir, environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: env }, ...elsewhere
    });
    expect(named.map((candidate) => [candidate.source, candidate.executable])).toEqual([['config', config], ['environment', env]]);

    for (const options of [{ executable: config, environment: process.env }, { environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: env } }]) {
      const runtime = await resolveCodexRuntime({ cwd: dir, requestTimeoutMs: 1_000, ...elsewhere, ...options });
      expect(runtime.diagnostics.map((probe) => probe.candidate.executable)).toEqual([options.executable ?? env]);
    }
    // A named one that is not there fails; nothing found takes its place.
    await expect(resolveCodexRuntime({
      executable: path.join(dir, 'missing', 'codex'), cwd: dir, environment: process.env, requestTimeoutMs: 1_000, ...elsewhere
    })).rejects.toBeInstanceOf(CodexRuntimeResolutionError);
    await expect(fs.readFile(ran, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips an old incompatible PATH binary and selects a compatible runtime', async () => {
    const dir = await testDirectory('task-monki-codex-path-');
    const oldCodex = await writeFakeCodex(path.join(dir, 'old'), 'codex', {
      version: '0.22.0',
      appServer: 'none'
    });
    const newCodex = await writeFakeCodex(path.join(dir, 'new'), 'codex', {
      version: '0.140.2'
    });

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: process.env,
      pathEntries: [path.dirname(oldCodex), path.dirname(newCodex)],
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    });

    expect(runtime.executable).toBe(newCodex);
    expect(runtime.version).toBe('0.140.2');
    expect(runtime.diagnostics.find((result) => result.version === '0.22.0')).toMatchObject({
      compatible: false
    });
  });

  it('fails an incompatible explicit override instead of silently ignoring it', async () => {
    const dir = await testDirectory('task-monki-codex-explicit-');
    const oldCodex = await writeFakeCodex(path.join(dir, 'old'), 'codex', {
      version: '0.22.0',
      appServer: 'none'
    });
    const newCodex = await writeFakeCodex(path.join(dir, 'new'), 'codex', {
      version: '0.141.0'
    });

    await expect(
      resolveCodexRuntime({
        executable: oldCodex,
        cwd: dir,
        environment: process.env,
        pathEntries: [path.dirname(newCodex)],
        appBundleCandidates: [],
        extensionRoots: [],
        requestTimeoutMs: 1_000
      })
    ).rejects.toBeInstanceOf(CodexRuntimeResolutionError);
  });

  // A version newer than the bindings is no refusal: the methods Task Monki calls decide.
  it('runs a newer Codex whose methods work, and refuses one that lacks a method in fixed words', async () => {
    const dir = await testDirectory('task-monki-codex-newer-');
    const newer = await writeFakeCodex(path.join(dir, 'newer'), 'codex', { version: '0.160.0' });
    const lacking = await writeFakeCodex(path.join(dir, 'lacking'), 'codex', {
      version: '0.200.0',
      missingMethods: ['turn/steer']
    });
    const resolve = (pathEntries: string[]) => resolveCodexRuntime({
      cwd: dir, environment: process.env, pathEntries, appBundleCandidates: [], extensionRoots: [], requestTimeoutMs: 1_000
    });

    await expect(resolve([path.dirname(newer)])).resolves.toMatchObject({
      executable: newer,
      version: '0.160.0',
      compatibility: { collaborationModes: true }
    });
    await expect(resolve([path.dirname(lacking)])).rejects.toMatchObject({
      code: 'RUNTIME_TOO_NEW',
      message: 'Codex 0.200.0 is newer than Task Monki supports (0.141.0).'
    });
  });

  // The person's own Codex is the one their terminal runs, which keeps their home: the first
  // compatible in PATH order, never a newer one found later.
  it('runs the first compatible Codex in PATH order, skipping an incompatible one before it', async () => {
    const dir = await testDirectory('task-monki-codex-first-');
    const ran = path.join(dir, 'app-server-runs.log');
    const old = await writeFakeCodex(path.join(dir, 'homebrew'), 'codex', { version: '0.22.0', appServer: 'none' });
    const own = await writeFakeCodex(path.join(dir, 'local-bin'), 'codex', { version: '0.160.0' });
    const later = await writeFakeCodex(path.join(dir, 'later'), 'codex', { version: '0.171.0', runRecord: ran });

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: process.env,
      pathEntries: [old, own, later].map((file) => path.dirname(file)),
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    });

    expect(runtime).toMatchObject({ executable: own, version: '0.160.0' });
    expect(runtime.diagnostics.map((result) => [result.version, result.compatible])).toEqual([['0.22.0', false], ['0.160.0', true]]);
    // None after it is probed.
    await expect(fs.readFile(ran, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Codex 0.160.0 started through the standalone installer's `~/.local/bin/codex` link fails the
  // probe's first sandboxed read: its sandbox helper refuses the link (`execvp() ... Operation not
  // permitted`). Started by its real path, it runs.
  it('launches a Codex found through a link by its real path', async () => {
    const dir = await testDirectory('task-monki-codex-link-');
    const target = await writeFakeCodex(path.join(dir, 'releases', '0.160.0', 'bin'), 'codex', { version: '0.160.0' });
    await fs.mkdir(path.join(dir, 'local-bin'));
    await fs.symlink(target, path.join(dir, 'local-bin', 'codex'));

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: process.env,
      pathEntries: [path.join(dir, 'local-bin')],
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    });

    expect(runtime).toMatchObject({ executable: await fs.realpath(target), version: '0.160.0' });
  });

  it('probes a compatible runtime without loading project instructions', async () => {
    const dir = await testDirectory('task-monki-codex-probe-');
    const probeRecord = path.join(dir, 'probe.json');
    const codex = await writeFakeCodex(path.join(dir, 'bin'), 'codex', {
      version: '0.141.0',
      probeRecord
    });

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: process.env,
      pathEntries: [path.dirname(codex)],
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    });

    expect(runtime.version).toBe('0.141.0');
    expect(runtime.compatibility.launch.argv).toEqual(['app-server', '--stdio']);
    // Compatibility must not load project instructions outside the probe's grants.
    const probe = JSON.parse(await fs.readFile(probeRecord, 'utf8'));
    expect(probe.cwd).not.toBe(dir);
    expect(probe.processCwd).toBe(probe.realCwd);
    expect(probe.ephemeral).toBe(true);
    expect(probe.filesystem).toEqual({ ':minimal': 'read', [probe.cwd]: 'read' });
    await expect(fs.access(probe.cwd)).rejects.toThrow();
  });

  it('rejects a runtime that launches App Server but lacks a required JSON-RPC method', async () => {
    const dir = await testDirectory('task-monki-codex-missing-');
    const incomplete = await writeFakeCodex(path.join(dir, 'incomplete'), 'codex', {
      missingMethods: ['turn/steer']
    });

    await expect(
      resolveCodexRuntime({
        cwd: dir,
        environment: process.env,
        pathEntries: [path.dirname(incomplete)],
        appBundleCandidates: [],
        extensionRoots: [],
        requestTimeoutMs: 1_000
      })
    ).rejects.toThrow('turn/steer');
  });

  // Requiring `collaborationMode/list` or `review/start`, which the adapter never calls, would
  // refuse a Codex that can run every turn.
  it('accepts a runtime without the methods the adapter never calls', async () => {
    const dir = await testDirectory('task-monki-codex-unused-methods-');
    const codex = await writeFakeCodex(path.join(dir, 'bin'), 'codex', {
      missingMethods: ['collaborationMode/list', 'review/start']
    });

    const runtime = await resolveCodexRuntime({
      executable: codex,
      cwd: dir,
      environment: process.env,
      requestTimeoutMs: 1_000
    });

    expect(runtime.executable).toBe(codex);
    expect(runtime.compatibility.requiredMethods).not.toContain('collaborationMode/list');
    expect(runtime.compatibility.requiredMethods).not.toContain('review/start');
    // Without `collaborationMode/list`, the experimental `turn/start.collaborationMode` is not sent.
    expect(runtime.compatibility.collaborationModes).toBe(false);
  });

  // `@openai/codex` is a development dependency, so its `node_modules/.bin/codex` shim is on PATH
  // for every npm script, and the packaged app carries the bundled binary. The system connection
  // runs the person's own Codex, never Task Monki's copy.
  it("never finds Task Monki's own Codex for the system connection", async () => {
    const dir = await testDirectory('task-monki-codex-own-install-');
    const app = path.join(dir, 'app');
    const ran = path.join(dir, 'own-runs.log');
    const recordRun = `require('node:fs').appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(' ') + '\\n'); process.exit(1);`;
    // The npm shim: `.bin/codex` links to the package's script.
    const shimTarget = await writeNodeExecutable(path.join(app, 'node_modules', '@openai', 'codex', 'bin'), 'codex.js', recordRun);
    await fs.mkdir(path.join(app, 'node_modules', '.bin'), { recursive: true });
    await fs.symlink(shimTarget, path.join(app, 'node_modules', '.bin', 'codex'));
    // The packaged binary, and a link to it elsewhere on PATH.
    const bundled = await writeNodeExecutable(path.join(app, 'resources', 'codex'), 'codex', recordRun);
    await fs.mkdir(path.join(dir, 'linked'), { recursive: true });
    await fs.symlink(bundled, path.join(dir, 'linked', 'codex'));
    const own = {
      environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: '' },
      bundledExecutable: bundled,
      ownInstallRoots: [path.join(app, 'node_modules'), path.join(app, 'resources')],
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    };
    const pathEntries = [
      path.join(app, 'node_modules', '.bin'),
      path.join(app, 'resources', 'codex'),
      path.join(dir, 'linked')
    ];

    await expect(resolveCodexRuntime({ cwd: dir, pathEntries, ...own }))
      .rejects.toMatchObject({ name: 'CodexRuntimeResolutionError', diagnostics: [] });
    await expect(fs.readFile(ran, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    // The person's own Codex beside them is found.
    const person = await writeFakeCodex(path.join(dir, 'person'), 'codex');
    await expect(
      resolveCodexRuntime({ cwd: dir, pathEntries: [...pathEntries, path.dirname(person)], ...own })
    ).resolves.toMatchObject({ executable: person, source: 'path' });
    await expect(fs.readFile(ran, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('runs the bundled Codex for a connection, and never one it could find', async () => {
    const dir = await testDirectory('task-monki-codex-bundled-');
    const bundled = await writeFakeCodex(path.join(dir, 'bundled'), 'codex');
    const ran = path.join(dir, 'found-runs.log');
    const onPath = await writeNodeExecutable(path.join(dir, 'path'), 'codex',
      `require('node:fs').appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(' ') + '\\n'); process.exit(1);`);
    const elsewhere = { pathEntries: [path.dirname(onPath)], appBundleCandidates: [], extensionRoots: [] };

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: '' },
      requestTimeoutMs: 1_000,
      discover: false,
      bundledExecutable: bundled,
      ...elsewhere
    });
    expect(runtime).toMatchObject({ executable: bundled, source: 'bundled' });
    expect(runtime.diagnostics.map((probe) => probe.candidate.executable)).toEqual([bundled]);

    // A named Codex still wins over the bundled one, for every connection.
    const named = await writeFakeCodex(path.join(dir, 'named'), 'codex');
    await expect(resolveCodexRuntime({
      executable: named, cwd: dir, requestTimeoutMs: 1_000, discover: false, bundledExecutable: bundled, ...elsewhere
    })).resolves.toMatchObject({ executable: named, source: 'config' });

    // Without a bundled one, a connection has no Codex rather than the person's own.
    await expect(resolveCodexRuntime({
      cwd: dir, environment: { ...process.env, [TASK_MONKI_CODEX_BIN_ENV]: '' }, discover: false, ...elsewhere
    })).rejects.toMatchObject({ code: 'RUNTIME_UNAVAILABLE', diagnostics: [] });
    await expect(fs.readFile(ran, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects thread/start when the requested permission profile is not attested', async () => {
    const dir = await testDirectory('task-monki-codex-profile-probe-');
    const executable = await writeFakeCodex(path.join(dir, 'bin'), 'codex', {
      invalidPermissionProfileEvidence: true
    });

    await expect(
      resolveCodexRuntime({
        cwd: dir,
        pathEntries: [path.dirname(executable)],
        appBundleCandidates: [],
        extensionRoots: []
      })
    ).rejects.toThrow('did not activate the requested Task Monki permission profile');
  });

  it('uses the documented listen stdio launch form when --stdio is unavailable', async () => {
    const dir = await testDirectory('task-monki-codex-listen-');
    const codex = await writeFakeCodex(path.join(dir, 'bin'), 'codex', {
      appServer: 'listen'
    });

    const runtime = await resolveCodexRuntime({
      cwd: dir,
      environment: process.env,
      pathEntries: [path.dirname(codex)],
      appBundleCandidates: [],
      extensionRoots: [],
      requestTimeoutMs: 1_000
    });

    expect(runtime.compatibility.launch).toMatchObject({
      argv: ['app-server', '--listen', 'stdio://'],
      form: 'listen-stdio'
    });
  });
});

interface FakeCodexOptions {
  version?: string;
  appServer?: 'stdio' | 'listen' | 'default' | 'none';
  /** App Server methods it answers as unknown, any of them. */
  missingMethods?: string[];
  invalidPermissionProfileEvidence?: boolean;
  probeRecord?: string;
  /** Records each run of `app-server`, its help or its server. */
  runRecord?: string;
}

async function writeFakeCodex(
  directory: string,
  name: string,
  options: FakeCodexOptions = {}
): Promise<string> {
  return writeNodeExecutable(directory, name, fakeCodexScript(options));
}

function fakeCodexScript({
  version = '0.141.0',
  appServer = 'stdio',
  missingMethods = [],
  invalidPermissionProfileEvidence = false,
  probeRecord,
  runRecord
}: FakeCodexOptions): string {
  return `#!/usr/bin/env node
const appServer = ${JSON.stringify(appServer)};
const missingMethods = new Set(${JSON.stringify(missingMethods)});
const invalidPermissionProfileEvidence = ${JSON.stringify(invalidPermissionProfileEvidence)};
const probeRecord = ${JSON.stringify(probeRecord)};
const runRecord = ${JSON.stringify(runRecord)};
if (runRecord && process.argv[2] === 'app-server') {
  require('node:fs').appendFileSync(runRecord, process.argv.slice(2).join(' ') + '\\n');
}

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli ${version}\\n');
  process.exit(0);
}

if (process.argv[2] === 'app-server' && process.argv.includes('--help')) {
  if (appServer === 'none') {
    process.stdout.write('Usage: codex [OPTIONS] [PROMPT]\\n');
  } else if (appServer === 'stdio') {
    process.stdout.write('Usage: codex app-server [OPTIONS]\\n  --stdio\\n  --listen <URL>\\n');
  } else if (appServer === 'listen') {
    process.stdout.write('Usage: codex app-server [OPTIONS]\\n  --listen <URL>\\n');
  } else {
    process.stdout.write('Usage: codex app-server\\n');
  }
  process.exit(0);
}

if (process.argv[2] !== 'app-server') {
  process.stderr.write('unsupported command\\n');
  process.exit(2);
}

const launched =
  (appServer === 'stdio' && process.argv.includes('--stdio')) ||
  (appServer === 'listen' &&
    process.argv.includes('--listen') &&
    process.argv.includes('stdio://')) ||
  (appServer === 'default' && process.argv.length === 3);

if (!launched) {
  process.stderr.write('unsupported app-server launch form\\n');
  process.exit(2);
}

const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');

rl.on('line', (line) => {
  const message = JSON.parse(line);
  if (!message.id || !message.method) return;
  if (message.method === 'initialize') {
    send({ id: message.id, result: {
      userAgent: 'fake-codex/${version}',
      codexHome: process.env.CODEX_HOME || process.cwd(),
      platformFamily: 'unix',
      platformOs: 'macos'
    } });
    return;
  }
  if (missingMethods.has(message.method)) {
    send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (message.method === 'collaborationMode/list') {
    send({ id: message.id, result: { data: [{ name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' }] } });
    return;
  }
  if (message.method === 'thread/start') {
    const cwd = message.params.cwd;
    if (probeRecord) require('node:fs').writeFileSync(probeRecord, JSON.stringify({
      cwd, realCwd: require('node:fs').realpathSync(cwd),
      processCwd: process.cwd(), ephemeral: message.params.ephemeral,
      filesystem: message.params.config.permissions.task_monki_capability_probe.filesystem
    }));
    send({ id: message.id, result: {
      activePermissionProfile: {
        id: invalidPermissionProfileEvidence
          ? ':workspace'
          : message.params.config.default_permissions,
        extends: null
      },
      runtimeWorkspaceRoots: [cwd]
    } });
    return;
  }
  send({ id: message.id, error: { code: -32602, message: 'Invalid params for ' + message.method } });
});
`;
}
