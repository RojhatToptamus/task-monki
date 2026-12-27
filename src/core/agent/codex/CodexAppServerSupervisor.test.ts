import { EventEmitter } from 'node:events';
import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { CodexExternalToolSettings } from './CodexToolConfig';
import {
  CODEX_APP_SERVER_NOTIFICATION_OPT_OUTS,
  CodexAppServerSupervisor,
  codexAppServerArgv,
  codexCompanionDirectory,
  resolveCodexAppServerArgv
} from './CodexAppServerSupervisor';
import { CodexRuntimeResolutionError } from './CodexRuntimeResolver';
import {
  codexExternalToolConfigOverrides,
  parseDisabledCodexMcpServerConfigOverrides,
  parseEnabledCodexMcpServerNames
} from './CodexToolConfig';
import { openTestPersistence } from '../../../testSupport/persistenceFixture';
import { resolveAgentGitExecutablePath } from '../../git/AgentGitMetadata';
import type { ApplicationPersistence } from '../../storage/sqlite/ApplicationPersistence';
import type { SqliteAgentRuntimeStore } from '../../storage/SqliteAgentRuntimeStore';

// These fixtures simulate children. Never send their PIDs to the host's
// process-tree terminator; real process ownership has separate coverage.
vi.mock('../../process/portableChildProcess', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../process/portableChildProcess')>(),
  terminatePortableProcessTree: async (child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') => {
    child.kill(signal);
  }
}));

const WEB_SEARCH_MODES: CodexExternalToolSettings['webSearchMode'][] = ['disabled', 'cached', 'live'];
const MCP_SERVER_MODES: CodexExternalToolSettings['mcpServers'][] = ['disabled', 'all'];
const APP_MODES: CodexExternalToolSettings['apps'][] = ['disabled', 'enabled'];
const SAMPLE_MCP_DISABLE_OVERRIDE =
  'mcp_servers.docs={enabled=false, command="docs-mcp", args=["--stdio"]}';

describe('Codex App Server launch configuration', () => {
  it('starts the embedded app-server with minimal built-in tool configuration overrides', () => {
    expect(codexAppServerArgv()).toEqual([
      'app-server',
      '--stdio',
      '-c',
      'features.apps=false',
      '-c',
      'web_search="disabled"'
    ]);
  });

  it('starts the embedded app-server with discovered MCP disable overrides', () => {
    expect(
      codexAppServerArgv({
        mcpServerConfigOverrides: [
          'mcp_servers.next-devtools={enabled=false, command="npx", args=["next-devtools-mcp@latest"]}'
        ]
      })
    ).toEqual([
      'app-server',
      '--stdio',
      '-c',
      'features.apps=false',
      '-c',
      'web_search="disabled"',
      '-c',
      'mcp_servers.next-devtools={enabled=false, command="npx", args=["next-devtools-mcp@latest"]}'
    ]);
  });

  it('uses documented Codex config overrides for opt-in external tools', () => {
    expect(
      codexAppServerArgv({
        toolSettings: {
          webSearchMode: 'live',
          mcpServers: 'all',
          apps: 'enabled'
        }
      })
    ).toEqual([
      'app-server',
      '--stdio',
      '-c',
      'features.apps=true',
      '-c',
      'web_search="live"'
    ]);
  });

  it('does not inspect MCP configuration when all MCP servers are allowed', async () => {
    await expect(
      resolveCodexAppServerArgv({
        executable: '/definitely/not/codex',
        cwd: process.cwd(),
        toolSettings: {
          webSearchMode: 'cached',
          mcpServers: 'all',
          apps: 'disabled'
        }
      })
    ).resolves.toEqual([
      'app-server',
      '--stdio',
      '-c',
      'features.apps=false',
      '-c',
      'web_search="cached"'
    ]);
  });

  it('projects every external tool config variation into App Server argv', () => {
    for (const webSearchMode of WEB_SEARCH_MODES) {
      for (const mcpServers of MCP_SERVER_MODES) {
        for (const apps of APP_MODES) {
          expect(
            codexAppServerArgv({
              toolSettings: {
                webSearchMode,
                mcpServers,
                apps
              },
              mcpServerConfigOverrides:
                mcpServers === 'disabled' ? [SAMPLE_MCP_DISABLE_OVERRIDE] : []
            })
          ).toEqual([
            'app-server',
            '--stdio',
            '-c',
            `features.apps=${apps === 'enabled' ? 'true' : 'false'}`,
            '-c',
            `web_search="${webSearchMode}"`,
            ...(mcpServers === 'disabled' ? ['-c', SAMPLE_MCP_DISABLE_OVERRIDE] : [])
          ]);
        }
      }
    }
  });

  it('normalizes malformed launch settings back to local-only', () => {
    expect(codexExternalToolConfigOverrides(undefined)).toEqual([
      'features.apps=false',
      'web_search="disabled"'
    ]);
  });

  it('builds transport-shaped MCP disable overrides without keeping env data', () => {
    const json = JSON.stringify([
      {
        name: 'next-devtools',
        enabled: true,
        transport: { type: 'stdio', command: 'npx', args: ['next-devtools-mcp@latest'] }
      },
      {
        name: 'openaiDeveloperDocs',
        enabled: true,
        transport: { type: 'streamable_http', url: 'https://developers.openai.com/mcp' }
      },
      {
        name: 'ask-starknet',
        enabled: false,
        transport: { type: 'stdio', command: 'npx', env: { KEY: 'secret' } }
      },
      {
        name: 'unsafe.server',
        enabled: true,
        transport: { type: 'stdio', command: 'node' }
      }
    ]);

    expect(parseDisabledCodexMcpServerConfigOverrides(json)).toEqual([
      'mcp_servers.next-devtools={enabled=false, command="npx", args=["next-devtools-mcp@latest"]}',
      'mcp_servers.openaiDeveloperDocs={enabled=false, url="https://developers.openai.com/mcp"}'
    ]);
    expect(parseEnabledCodexMcpServerNames(json)).toEqual([
      'next-devtools',
      'openaiDeveloperDocs'
    ]);
  });

  it('opts out of the parts that nothing shows, and takes those that a chat shows', () => {
    const optedOut: readonly string[] = CODEX_APP_SERVER_NOTIFICATION_OPT_OUTS;
    expect(optedOut).toEqual(expect.arrayContaining(['item/reasoning/textDelta', 'item/reasoning/summaryTextDelta', 'item/plan/delta', 'turn/diff/updated']));
    expect(optedOut).not.toContain('item/agentMessage/delta');
    expect(optedOut).not.toContain('item/commandExecution/outputDelta');
  });

  it('does not spawn or leave STARTING state when shutdown wins a durable-start race', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-supervisor-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const originalCreate = store.createAgentServer.bind(store);
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let createdResolve!: () => void;
    const created = new Promise<void>((resolve) => {
      createdResolve = resolve;
    });
    store.createAgentServer = async (input) => {
      const record = await originalCreate(input);
      createdResolve();
      await createGate;
      return record;
    };
    const spawnProcess = vi.fn();
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess
    });

    const starting = supervisor.start();
    await created;
    const stopping = supervisor.shutdown();
    releaseCreate();

    await expect(starting).rejects.toThrow('canceled');
    await stopping;
    expect(spawnProcess).not.toHaveBeenCalled();
    expect((await store.snapshot()).servers).toEqual([
      expect.objectContaining({ status: 'EXITED' })
    ]);
    await expect(supervisor.start()).rejects.toThrow('shut down');
    store.createAgentServer = originalCreate;
    await closeRuntimeStore(store, directory);
  });

  // A program's first start can be slow, and one that said no version in time was called missing.
  it('knows a named Codex that is there without its version from one that is not', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-named-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const [mute, broken] = [path.join(directory, 'codex'), path.join(directory, 'codex-broken')];
    await fs.writeFile(mute, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // The system calls this one "not found" too, because its interpreter is.
    await fs.writeFile(broken, '#!/missing/sh\n', { mode: 0o755 });
    const found = async (executable: string) => {
      const supervisor = new CodexAppServerSupervisor(store, { cwd: directory, appVersion: 'test', environment: { PATH: process.env.PATH }, executable });
      await supervisor.start().catch(() => undefined);
      return supervisor.foundRuntime;
    };
    expect(await found(mute)).toEqual({ found: true });
    expect(await found(broken)).toEqual({ found: true });
    expect(await found(path.join(directory, 'missing'))).toEqual({ found: false });
    await closeRuntimeStore(store, directory);
  });

  // The code tells the connection why no Codex runs, and the type tells readiness whether one was
  // found.
  it('throws the resolver\'s refusal with its code and type, its diagnostics redacted', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-refusal-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const spawnProcess = vi.fn();
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      environment: { PATH: process.env.PATH, OPENAI_API_KEY: 'codex-refusal-secret' },
      runtimeResolver: async () => {
        throw new CodexRuntimeResolutionError([{
          candidate: { executable: '/home/dana/.local/bin/codex', source: 'path', explicit: false },
          compatible: false,
          version: '0.200.0',
          missingMethods: ['turn/steer'],
          tooNew: true,
          detail: 'Codex App Server exited: OPENAI_API_KEY=codex-refusal-secret'
        }]);
      },
      spawnProcess
    });

    const refusal = await supervisor.start().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(CodexRuntimeResolutionError);
    expect(refusal).toMatchObject({ code: 'RUNTIME_TOO_NEW', message: 'Codex 0.200.0 is newer than Task Monki supports (0.180.0).' });
    expect(JSON.stringify((refusal as CodexRuntimeResolutionError).diagnostics)).not.toContain('codex-refusal-secret');
    expect(supervisor.foundRuntime).toEqual({ found: true, version: '0.200.0' });
    expect(spawnProcess).not.toHaveBeenCalled();
    await closeRuntimeStore(store, directory);
  });

  // Codex's native layout holds `codex-path` beside `bin/`; without it on the PATH, commands have
  // no `rg`.
  it("finds Codex's companion tools beside its bin folder, else beside the executable", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-companion-'));
    try {
      const vendor = path.join(directory, 'vendor');
      await fs.mkdir(path.join(vendor, 'bin'), { recursive: true });
      await expect(codexCompanionDirectory(path.join(vendor, 'bin', 'codex'))).resolves.toBeUndefined();
      await fs.mkdir(path.join(vendor, 'codex-path'));
      await expect(codexCompanionDirectory(path.join(vendor, 'bin', 'codex'))).resolves.toBe(path.join(vendor, 'codex-path'));
      await expect(codexCompanionDirectory(path.join(directory, 'codex'))).resolves.toBeUndefined();
      await fs.mkdir(path.join(directory, 'codex-path'));
      await expect(codexCompanionDirectory(path.join(directory, 'codex'))).resolves.toBe(path.join(directory, 'codex-path'));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('preserves packaged tools in the startup path and redacts process diagnostics', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-supervisor-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild();
    const companionDirectory = path.join(directory, 'codex-path');
    await fs.mkdir(companionDirectory);
    const diagnostics: string[] = [];
    let spawnedEnvironment: NodeJS.ProcessEnv | undefined;
    let detached: boolean | undefined;
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      environment: {
        PATH: process.env.PATH,
        CODEX_HOME: path.join(directory, 'codex-home'),
        OPENAI_API_KEY: 'codex-environment-secret'
      },
      runtimeResolver: async () => ({
        ...resolvedCodexRuntime(),
        executable: path.join(directory, 'codex')
      }),
      argvResolver: async () => [
        'app-server',
        '--stdio',
        '--token',
        'codex-argv-secret',
        '-c',
        'mcp_servers.remote={url="https://user:codex-url-secret@example.test/rpc?token=codex-query-secret"}'
      ],
      spawnProcess: (_executable, _argv, options) => {
        spawnedEnvironment = options.env;
        detached = options.detached;
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    });
    supervisor.events.on('diagnostic', (value) => diagnostics.push(value));

    await supervisor.start();
    child.stderr.write('OPENAI_API_KEY=codex-environment-');
    child.stderr.write('secret Authorization: Bearer codex-bearer-secret\n');
    await supervisor.shutdown();

    const server = (await store.snapshot()).servers[0]!;
    const durable = JSON.stringify(server);
    const gitDirectory = path.dirname(await resolveAgentGitExecutablePath());
    expect(spawnedEnvironment).toEqual({
      PATH: [
        gitDirectory,
        companionDirectory,
        ...(process.env.PATH ?? '').split(path.delimiter).filter(
          (candidate) => candidate && path.resolve(candidate) !== gitDirectory
        )
      ].join(path.delimiter),
      CODEX_HOME: path.join(directory, 'codex-home')
    });
    expect(detached).toBe(process.platform !== 'win32');
    expect(durable).toContain('[REDACTED]');
    for (const secret of [
      'codex-environment-secret',
      'codex-argv-secret',
      'codex-url-secret',
      'codex-query-secret',
      'codex-bearer-secret'
    ]) {
      expect(durable).not.toContain(secret);
      expect(diagnostics.join('\n')).not.toContain(secret);
    }
    await closeRuntimeStore(store, directory);
  });

  it('delivers journaled notifications before emitting process exit', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-drain-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild();
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    });
    const client = await supervisor.start();
    const appendProtocolMessage = store.appendProtocolMessage.bind(store);
    let releaseNotificationAppend!: () => void;
    let markNotificationAppendStarted!: () => void;
    const notificationAppendGate = new Promise<void>((resolve) => {
      releaseNotificationAppend = resolve;
    });
    const notificationAppendStarted = new Promise<void>((resolve) => {
      markNotificationAppendStarted = resolve;
    });
    vi.spyOn(store, 'appendProtocolMessage').mockImplementation(
      async (serverId, direction, raw, metadata) => {
        if (direction === 'INBOUND' && raw.includes('thread/closed')) {
          markNotificationAppendStarted();
          await notificationAppendGate;
        }
        return appendProtocolMessage(serverId, direction, raw, metadata);
      }
    );
    const lifecycleOrder: string[] = [];
    client.events.on('notification', () => lifecycleOrder.push('notification'));
    const exited = new Promise<void>((resolve) => {
      supervisor.events.once('exit', () => {
        lifecycleOrder.push('exit');
        resolve();
      });
    });

    (child.stdout as PassThrough).write(
      `${JSON.stringify({
        method: 'thread/closed',
        params: { threadId: 'thread-1' }
      })}\n`
    );
    await notificationAppendStarted;
    child.emit('close', 17, null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lifecycleOrder).toEqual([]);

    releaseNotificationAppend();
    await exited;
    expect(lifecycleOrder).toEqual(['notification', 'exit']);

    await closeRuntimeStore(store, directory);
  });

  it('fences replacement startup when inbound delivery cannot be drained', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-drain-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild();
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    });
    const client = await supervisor.start();
    vi.spyOn(client, 'drainInbound').mockRejectedValue(
      new Error('injected inbound drain failure')
    );
    const exited = new Promise<void>((resolve) => {
      supervisor.events.once('exit', () => resolve());
    });

    child.emit('close', 17, null);
    await exited;

    await expect(supervisor.start()).rejects.toThrow('lifecycle is fenced');
    await closeRuntimeStore(store, directory);
  });

  it('terminates and fences the client even when exit persistence fails', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'task-monki-codex-termination-store-failure-')
    );
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild();
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      shutdownGraceTimeoutMs: 10,
      shutdownKillTimeoutMs: 10,
      closeHandlingTimeoutMs: 1_000
    });

    const client = await supervisor.start();
    const close = vi.spyOn(client, 'close');
    const updateAgentServer = store.updateAgentServer.bind(store);
    vi.spyOn(store, 'updateAgentServer').mockImplementation(async (serverId, patch) => {
      if (
        patch.status === 'EXITED' ||
        patch.status === 'FAILED' ||
        patch.status === 'LOST'
      ) {
        throw new Error('injected termination persistence failure');
      }
      return updateAgentServer(serverId, patch);
    });

    await expect(
      supervisor.terminateUnresponsive('acknowledgement persistence failed')
    ).rejects.toThrow('could not be fully confirmed and persisted');
    expect(close).toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(child.signalCode).toBe('SIGTERM');
    expect(supervisor.currentClient).toBeUndefined();
    await expect(supervisor.start()).rejects.toThrow('lifecycle is fenced');

    await closeRuntimeStore(store, directory);
  });

  it('hard-fences an unresponsive process when TERM and KILL cannot confirm exit', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-stubborn-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild({ closeOnKill: false });
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      shutdownGraceTimeoutMs: 10,
      shutdownKillTimeoutMs: 10,
      closeHandlingTimeoutMs: 10
    });

    await supervisor.start();
    await expect(supervisor.terminateUnresponsive('health check failed')).rejects.toThrow(
      'did not exit after SIGKILL'
    );
    expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
    expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    await expect(supervisor.start()).rejects.toThrow('lifecycle is fenced');
    expect(supervisor.currentServer).toMatchObject({ status: 'LOST' });

    await closeRuntimeStore(store, directory);
  });

  it('coalesces safety-fence and close-handler process-tree termination', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-fence-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild({ closeBeforeExitConfirmation: true });
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }
    });

    await supervisor.start();
    await supervisor.terminateAndFence('unsafe provider settings');

    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(supervisor.currentServer).toMatchObject({ status: 'EXITED' });
    await closeRuntimeStore(store, directory);
  });

  it('confirms process-tree absence after a signal-send race during normal shutdown', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-close-race-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild({ closeAfterSignalFailure: true });
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      shutdownGraceTimeoutMs: 100,
      shutdownKillTimeoutMs: 10,
      closeHandlingTimeoutMs: 1_000
    });

    const client = await supervisor.start();
    const lifecycleOrder: string[] = [];
    const updateAgentServer = store.updateAgentServer.bind(store);
    vi.spyOn(store, 'updateAgentServer').mockImplementation(async (serverId, patch) => {
      if (patch.status === 'STOPPING') lifecycleOrder.push('stopping');
      return updateAgentServer(serverId, patch);
    });
    const closeClient = client.close.bind(client);
    vi.spyOn(client, 'close').mockImplementation((reason) => {
      lifecycleOrder.push('client-close');
      closeClient(reason);
    });

    await supervisor.shutdown();

    expect(lifecycleOrder.slice(0, 2)).toEqual(['stopping', 'client-close']);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(supervisor.currentServer).toMatchObject({
      status: 'EXITED',
      exitCode: 0,
      signal: null
    });
    await closeRuntimeStore(store, directory);
  });

  it('preserves signal failures when process-tree absence cannot be confirmed', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-signal-failure-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild({ closeOnKill: false });
    child.kill.mockImplementation((signal: NodeJS.Signals = 'SIGTERM') => {
      throw Object.assign(new Error(`${signal} kill EPERM`), {
        code: 'EPERM',
        syscall: 'kill'
      });
    });
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      shutdownGraceTimeoutMs: 10,
      shutdownKillTimeoutMs: 10,
      closeHandlingTimeoutMs: 10
    });

    await supervisor.start();
    const failure = await supervisor.shutdown().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    const terminationFailure = Array.from((failure as AggregateError).errors)[0];
    expect(terminationFailure).toBeInstanceOf(AggregateError);
    expect(
      Array.from((terminationFailure as AggregateError).errors).map(
        (error) => (error as Error).message
      )
    ).toEqual([
      'SIGTERM kill EPERM',
      'SIGKILL kill EPERM',
      'Codex App Server process 7676 did not exit after SIGKILL.'
    ]);
    expect(child.kill).toHaveBeenCalledTimes(2);
    await closeRuntimeStore(store, directory);
  });

  it('refuses a replacement generation when prior exit cleanup cannot confirm termination', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-prior-tree-'));
    const store = await openRuntimeStore(path.join(directory, 'store'));
    const child = fakeCodexChild({ closeOnKill: false });
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    const supervisor = new CodexAppServerSupervisor(store, {
      cwd: directory,
      appVersion: 'test',
      runtimeResolver: async () => resolvedCodexRuntime(),
      argvResolver: async () => ['app-server', '--stdio'],
      spawnProcess,
      shutdownGraceTimeoutMs: 10,
      shutdownKillTimeoutMs: 10,
      closeHandlingTimeoutMs: 50
    });

    await supervisor.start();
    child.emit('close', 0, null);

    await expect(supervisor.start()).rejects.toThrow(
      /Timed out finalizing the prior Codex App Server exit|did not exit|lifecycle is fenced/
    );
    expect(spawnProcess).toHaveBeenCalledTimes(1);

    await closeRuntimeStore(store, directory);
  });
});

const persistenceByRuntimeStore = new WeakMap<
  SqliteAgentRuntimeStore,
  ApplicationPersistence
>();

async function openRuntimeStore(profileRoot: string): Promise<SqliteAgentRuntimeStore> {
  const persistence = await openTestPersistence(profileRoot);
  persistenceByRuntimeStore.set(persistence.agentRuntime, persistence);
  return persistence.agentRuntime;
}

async function closeRuntimeStore(
  store: SqliteAgentRuntimeStore,
  fixtureRoot: string
): Promise<void> {
  const persistence = persistenceByRuntimeStore.get(store);
  if (!persistence) {
    throw new Error('Codex supervisor test runtime has no persistence owner.');
  }
  await persistence.close();
  // A program that could not start is known before its launcher ends, and Windows keeps the launcher's folder until then.
  await fs.rm(fixtureRoot, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 10 : 0 });
}

function resolvedCodexRuntime() {
  return {
    executable: '/fake/codex',
    source: 'config' as const,
    version: '0.144.2',
    diagnostics: []
  };
}

function fakeCodexChild(
  options: {
    closeOnKill?: boolean;
    closeBeforeExitConfirmation?: boolean;
    closeAfterSignalFailure?: boolean;
  } = {}
): ChildProcessWithoutNullStreams & {
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
} {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams & { stderr: PassThrough };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let killed = false;
  const kill = vi.fn((signal: NodeJS.Signals = 'SIGTERM') => {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    killed = true;
    if (options.closeAfterSignalFailure) {
      queueMicrotask(() => {
        exitCode = 0;
        child.emit('close', 0, null);
      });
      throw Object.assign(new Error('kill EPERM'), {
        code: 'EPERM',
        syscall: 'kill'
      });
    }
    if (options.closeOnKill !== false) {
      if (options.closeBeforeExitConfirmation) {
        queueMicrotask(() => {
          child.emit('close', null, signal);
          setImmediate(() => {
            signalCode = signal;
          });
        });
      } else {
        signalCode = signal;
        queueMicrotask(() => child.emit('close', null, signal));
      }
    }
    return true;
  });
  Object.assign(child, {
    stdin,
    stdout,
    stderr,
    pid: 7676,
    kill
  });
  Object.defineProperties(child, {
    exitCode: { get: () => exitCode },
    signalCode: { get: () => signalCode },
    killed: { get: () => killed }
  });
  let input = '';
  stdin.on('data', (chunk) => {
    input += chunk.toString('utf8');
    for (;;) {
      const newline = input.indexOf('\n');
      if (newline < 0) break;
      const line = input.slice(0, newline);
      input = input.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line) as { id?: number; method?: string };
      if (message.method === 'initialize' && message.id !== undefined) {
        stdout.write(`${JSON.stringify({ id: message.id, result: {} })}\n`);
      }
    }
  });
  return child as ChildProcessWithoutNullStreams & {
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
}
