import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sanitizeEnvironment } from '../../process/ProcessSupervisor';
import {
  isPortableProcessTreeRunning,
  terminatePortableProcessTree,
  waitForPortableProcessTreeExit
} from '../../process/portableChildProcess';
import {
  execFileOwnedPortable,
  spawnOwnedPortable
} from '../../process/ownedProcess';
import {
  compareCodexVersions,
  parseCodexVersionOutput
} from './CodexRuntimeVersion';
import { CODEX_ENVIRONMENT_POLICY } from './CodexEnvironmentPolicy';
import { CODEX_PROTOCOL_RUNTIME_VERSION } from './protocol/metadata';

export const TASK_MONKI_CODEX_BIN_ENV = 'TASK_MONKI_CODEX_BIN';

/**
 * The App Server methods every connection's turns call, which the probe requires. It asks
 * for nothing else: a Codex that answers these runs, whatever its version.
 */
export const TASK_MONKI_REQUIRED_CODEX_APP_SERVER_METHODS = [
  'account/read',
  'model/list',
  'thread/start',
  'thread/resume',
  'thread/fork',
  'thread/read',
  'turn/start',
  'turn/steer',
  'turn/interrupt'
] as const;

/** The words a Codex newer than the bindings is refused in, where it lacks a method Task Monki calls. */
export function codexTooNewMessage(version: string): string {
  return `Codex ${version} is newer than Task Monki supports (${CODEX_PROTOCOL_RUNTIME_VERSION}).`;
}

export type TaskMonkiCodexAppServerMethod =
  (typeof TASK_MONKI_REQUIRED_CODEX_APP_SERVER_METHODS)[number];

export type CodexRuntimeCandidateSource =
  | 'config'
  | 'environment'
  | 'bundled'
  | 'path'
  | 'codex-app-bundle'
  | 'vscode-extension-bundle';

export interface CodexRuntimeCandidate {
  executable: string;
  source: CodexRuntimeCandidateSource;
  explicit: boolean;
  detail?: string;
}

export interface CodexAppServerLaunch {
  argv: string[];
  transport: 'STDIO';
  form: 'stdio-flag' | 'listen-stdio' | 'default-stdio';
}

export interface CodexAppServerCompatibility {
  launch: CodexAppServerLaunch;
  requiredMethods: TaskMonkiCodexAppServerMethod[];
  /**
   * Whether the experimental API answers `collaborationMode/list`: the gate for sending the
   * experimental `turn/start.collaborationMode` extension. False where it could not be shown.
   */
  collaborationModes: boolean;
}

export interface ResolvedCodexRuntime {
  executable: string;
  source: CodexRuntimeCandidateSource;
  version: string;
  compatibility: CodexAppServerCompatibility;
  diagnostics: CodexRuntimeProbeResult[];
}

export interface CodexRuntimeProbeResult {
  candidate: CodexRuntimeCandidate;
  compatible: boolean;
  version?: string;
  launch?: CodexAppServerLaunch;
  missingMethods?: TaskMonkiCodexAppServerMethod[];
  /** It lacks a method Task Monki calls, and its version is newer than the bindings'. */
  tooNew?: true;
  /** Its App Server answers `collaborationMode/list` (see `CodexAppServerCompatibility`). */
  collaborationModes?: boolean;
  detail: string;
}

export interface CodexRuntimeResolverOptions {
  /** A path named in Settings › Agents: the only Codex probed when set. */
  executable?: string;
  cwd: string;
  environment?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  /**
   * Whether the person's own Codex is looked for on PATH, in Codex.app and in editor
   * extensions: only for a runtime's system connection, which writes their home.
   * Defaults to true.
   */
  discover?: boolean;
  /**
   * The Codex the app ships: what a connection Task Monki signs in runs when no path or
   * `TASK_MONKI_CODEX_BIN` names one. Not used where `discover` is on.
   */
  bundledExecutable?: string;
  /**
   * Folders of Task Monki's own install, such as its `node_modules` and its packaged resources.
   * Discovery never takes a Codex inside one, nor the bundled executable, by real path: the
   * person's own Codex is never Task Monki's copy.
   */
  ownInstallRoots?: readonly string[];
  pathEntries?: string[];
  appBundleCandidates?: string[];
  extensionRoots?: string[];
}

interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

export class CodexRuntimeResolutionError extends Error {
  /**
   * Why no Codex runs, as a connection says it: `RUNTIME_TOO_NEW` when the person's own
   * Codex, the first found, lacks a method Task Monki calls and is newer than the bindings; else
   * `RUNTIME_UNAVAILABLE`.
   */
  readonly code: 'RUNTIME_TOO_NEW' | 'RUNTIME_UNAVAILABLE';
  /** The person's own Codex's version: the first whose version was read, in discovery order. None where no Codex was found. */
  readonly foundVersion: string | undefined;

  constructor(readonly diagnostics: CodexRuntimeProbeResult[]) {
    const own = diagnostics.find((result) => result.version);
    const tooNew = own?.tooNew ? own.version : undefined;
    super(tooNew ? codexTooNewMessage(tooNew) : formatResolutionError(diagnostics));
    this.name = 'CodexRuntimeResolutionError';
    this.code = tooNew ? 'RUNTIME_TOO_NEW' : 'RUNTIME_UNAVAILABLE';
    this.foundVersion = own?.version;
  }
}

export async function resolveCodexRuntime(
  options: CodexRuntimeResolverOptions
): Promise<ResolvedCodexRuntime> {
  const candidates = await discoverCodexRuntimeCandidates(options);
  if (candidates.length === 0) {
    throw new CodexRuntimeResolutionError([]);
  }

  // The first compatible Codex in discovery order runs: a named one, else the `codex` the person's
  // terminal runs (PATH in order), then Codex.app, then editor extensions. It keeps their home, so
  // none after it is probed; an incompatible one before it is skipped. A Codex newer than
  // the bindings runs where the methods Task Monki calls work.
  const diagnostics: CodexRuntimeProbeResult[] = [];
  for (const candidate of candidates) {
    const result = await probeCodexRuntime(candidate, options);
    diagnostics.push(result);
    if (!result.compatible || !result.version || !result.launch) continue;
    return {
      executable: candidate.executable,
      source: candidate.source,
      version: result.version,
      compatibility: {
        launch: result.launch,
        requiredMethods: [...TASK_MONKI_REQUIRED_CODEX_APP_SERVER_METHODS],
        collaborationModes: result.collaborationModes === true
      },
      diagnostics
    };
  }
  throw new CodexRuntimeResolutionError(diagnostics);
}

export async function discoverCodexRuntimeCandidates(
  options: CodexRuntimeResolverOptions
): Promise<CodexRuntimeCandidate[]> {
  const environment = options.environment ?? process.env;
  const candidates: CodexRuntimeCandidate[] = [];
  const seen = new Set<string>();

  const add = async (
    executable: string | undefined,
    source: CodexRuntimeCandidateSource,
    explicit: boolean,
    detail?: string
  ) => {
    const trimmed = executable?.trim();
    if (!trimmed) {
      return;
    }
    const resolved = await resolveExecutableCandidate(trimmed, environment);
    if (!resolved) {
      return;
    }
    const key = await candidateKey(resolved);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    // A link is launched by its target, its real path: Codex's filesystem sandbox helper runs the
    // path Codex was started by under `sandbox-exec`, which refuses a link such as the standalone
    // installer's `~/.local/bin/codex` (`execvp() ... Operation not permitted`, Codex 0.160.0), so a
    // Codex started through one fails its first sandboxed read.
    const link = (await fs.lstat(resolved).catch(() => undefined))?.isSymbolicLink();
    candidates.push({ executable: link ? key : resolved, source, explicit, detail });
  };

  await add(options.executable, 'config', true);
  await add(environment[TASK_MONKI_CODEX_BIN_ENV], 'environment', true, TASK_MONKI_CODEX_BIN_ENV);
  // A named Codex is the only one discovered and probed: none found on PATH, in an app bundle or
  // in an editor extension runs, not even for diagnostics.
  if (options.executable?.trim() || environment[TASK_MONKI_CODEX_BIN_ENV]?.trim()) return candidates;
  // A connection Task Monki signs in runs the bundled Codex; only the system connection runs the
  // person's own, where one is found.
  if (options.discover === false) {
    await add(options.bundledExecutable, 'bundled', false);
    return candidates;
  }

  const ownInstall = await ownInstallPaths(options);
  const discovered = async (executable: string, source: CodexRuntimeCandidateSource) => {
    if (!(await isOwnInstall(executable, ownInstall))) await add(executable, source, false);
  };
  for (const candidate of await pathCodexCandidates(options.pathEntries, environment)) {
    await discovered(candidate, 'path');
  }

  for (const candidate of options.appBundleCandidates ?? defaultCodexAppBundleCandidates()) {
    await discovered(candidate, 'codex-app-bundle');
  }

  for (const candidate of await extensionCodexCandidates(
    options.extensionRoots ?? defaultExtensionRoots()
  )) {
    await discovered(candidate, 'vscode-extension-bundle');
  }

  return candidates;
}

/** Task Monki's own install, by real path: its folders and its bundled Codex. */
async function ownInstallPaths(
  options: Pick<CodexRuntimeResolverOptions, 'ownInstallRoots' | 'bundledExecutable'>
): Promise<{ roots: string[]; executables: Set<string> }> {
  const roots = await Promise.all(
    (options.ownInstallRoots ?? []).filter((root) => root.trim()).map(candidateKey)
  );
  const executables = new Set(
    options.bundledExecutable?.trim() ? [await candidateKey(options.bundledExecutable)] : []
  );
  return { roots, executables };
}

/** Whether a found Codex is Task Monki's own copy: a shim that resolves into it counts too. */
async function isOwnInstall(
  executable: string,
  own: { roots: readonly string[]; executables: ReadonlySet<string> }
): Promise<boolean> {
  const real = await candidateKey(executable);
  if (own.executables.has(real)) return true;
  return own.roots.some((root) => {
    const relative = path.relative(root, real);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}

export async function probeCodexRuntime(
  candidate: CodexRuntimeCandidate,
  options: Pick<CodexRuntimeResolverOptions, 'cwd' | 'environment' | 'requestTimeoutMs'>
): Promise<CodexRuntimeProbeResult> {
  let version: string;
  try {
    version = await probeCodexVersion(candidate.executable, options.cwd, options.environment);
  } catch (error) {
    return {
      candidate,
      compatible: false,
      detail: `Could not read Codex version: ${errorMessage(error)}`
    };
  }

  const launchForms = await supportedAppServerLaunchForms(
    candidate.executable,
    options.cwd,
    options.environment
  );
  if (launchForms.length === 0) {
    return {
      candidate,
      compatible: false,
      version,
      detail: 'Codex App Server command or stdio transport was not detected.'
    };
  }

  let lastDetail = '';
  for (const launch of launchForms) {
    const capabilityResult = await probeJsonRpcCapabilities(candidate.executable, launch, {
      environment: options.environment,
      requestTimeoutMs: options.requestTimeoutMs
    });
    if (capabilityResult.ok) {
      return {
        candidate,
        compatible: true,
        version,
        launch,
        collaborationModes: capabilityResult.collaborationModes,
        detail: `Compatible Codex App Server via ${launch.form}.`
      };
    }
    lastDetail = capabilityResult.detail;
    if (capabilityResult.missingMethods?.length) {
      // A Codex newer than the bindings that dropped a method Task Monki calls is too new for it.
      const tooNew = compareCodexVersions(version, CODEX_PROTOCOL_RUNTIME_VERSION) > 0;
      return {
        candidate,
        compatible: false,
        version,
        launch,
        missingMethods: capabilityResult.missingMethods,
        ...(tooNew ? { tooNew: true as const } : {}),
        detail: `Codex App Server is missing required methods: ${capabilityResult.missingMethods.join(', ')}.`
      };
    }
    if (capabilityResult.incompatible) {
      return {
        candidate,
        compatible: false,
        version,
        launch,
        detail: capabilityResult.detail
      };
    }
  }

  return {
    candidate,
    compatible: false,
    version,
    detail: lastDetail || 'Codex App Server did not initialize over stdio.'
  };
}

export async function probeCodexVersion(
  executable: string,
  cwd: string,
  environment?: NodeJS.ProcessEnv
): Promise<string> {
  const { stdout } = await execFileOwnedPortable(executable, ['--version'], {
    cwd,
    env: sanitizeEnvironment(
      environment ?? process.env,
      CODEX_ENVIRONMENT_POLICY.allowedKeys
    ),
    timeout: 10_000,
    maxBuffer: 1024 * 1024
  });
  return parseCodexVersionOutput(stdout);
}

async function supportedAppServerLaunchForms(
  executable: string,
  cwd: string,
  environment?: NodeJS.ProcessEnv
): Promise<CodexAppServerLaunch[]> {
  const help = await execFileText(executable, ['app-server', '--help'], {
    cwd,
    environment
  });
  if (!hasAppServerHelp(help)) {
    return [];
  }

  const forms: CodexAppServerLaunch[] = [];
  if (/(^|\s)--stdio(\s|$)/.test(help)) {
    forms.push({
      argv: ['app-server', '--stdio'],
      transport: 'STDIO',
      form: 'stdio-flag'
    });
  }
  if (/(^|\s)--listen(\s|$)/.test(help)) {
    forms.push({
      argv: ['app-server', '--listen', 'stdio://'],
      transport: 'STDIO',
      form: 'listen-stdio'
    });
  }
  if (forms.length === 0 && /(^|\n)\s*Usage:\s+.*\bapp-server\b/i.test(help)) {
    forms.push({
      argv: ['app-server'],
      transport: 'STDIO',
      form: 'default-stdio'
    });
  }
  return forms;
}

function hasAppServerHelp(help: string): boolean {
  return (
    /(^|\n)\s*Usage:\s+.*\bapp-server\b/i.test(help) ||
    /Launch (the )?Codex app server/i.test(help) ||
    /\bcodex app-server\b/.test(help)
  );
}

async function probeJsonRpcCapabilities(
  executable: string,
  launch: CodexAppServerLaunch,
  options: Pick<CodexRuntimeResolverOptions, 'environment' | 'requestTimeoutMs'>
): Promise<
  | { ok: true; collaborationModes: boolean }
  | {
      ok: false;
      detail: string;
      missingMethods?: TaskMonkiCodexAppServerMethod[];
      incompatible?: boolean;
    }
> {
  const codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-codex-probe-'));
  // Probe capabilities without loading a user's project instructions or configuration.
  const child = spawnOwnedPortable(executable, launch.argv, {
    cwd: codexHome,
    env: {
      ...sanitizeEnvironment(
        options.environment ?? process.env,
        CODEX_ENVIRONMENT_POLICY.allowedKeys
      ),
      CODEX_HOME: codexHome
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32'
  }) as ChildProcessWithoutNullStreams;

  let stderr = '';
  const timeoutMs = options.requestTimeoutMs ?? 2_500;
  const pending = new Map<
    number,
    {
      resolve(value: JsonRpcResponse): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();

  const failPending = (message: string) => {
    for (const [id, request] of pending) {
      clearTimeout(request.timer);
      request.reject(new Error(`${message} while waiting for request ${id}.`));
    }
    pending.clear();
  };

  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on('line', (line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as JsonRpcResponse;
    } catch {
      failPending(`Codex App Server emitted non-JSON output: ${line.slice(0, 200)}`);
      return;
    }
    if (!isJsonRpcResponse(parsed)) {
      return;
    }
    const request = pending.get(parsed.id);
    if (!request) {
      return;
    }
    pending.delete(parsed.id);
    clearTimeout(request.timer);
    request.resolve(parsed);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString('utf8')}`.slice(-4096);
  });
  child.once('close', () => {
    failPending(`Codex App Server exited: ${stderr.trim() || 'no diagnostic output'}`);
  });
  child.once('error', (error) => {
    failPending(error.message);
  });

  let nextId = 1;
  const request = (method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> => {
    const id = nextId;
    nextId += 1;
    const payload = JSON.stringify({ method, id, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex App Server request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${payload}\n`);
    });
  };
  const notify = (method: string, params: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ method, params })}\n`);
  };

  try {
    await waitForSpawn(child);
    const initialized = await request('initialize', {
      clientInfo: {
        name: 'task_monki_probe',
        title: 'Task Monki Probe',
        version: '0.1.0'
      },
      capabilities: {
        experimentalApi: true
      }
    });
    if (initialized.error) {
      return {
        ok: false,
        detail: `initialize failed: ${initialized.error.message ?? 'unknown error'}`
      };
    }
    notify('initialized', {});

    const missingMethods: TaskMonkiCodexAppServerMethod[] = [];
    let permissionProfileProblem: string | undefined;
    // Not required: the gate for the experimental `turn/start.collaborationMode`. Any error, a
    // method not found or an experimental API it does not grant, shows none (fail closed).
    const collaborationModes = request('collaborationMode/list', {}).then(
      (response) => !response.error,
      () => false
    );
    await Promise.all(
      TASK_MONKI_REQUIRED_CODEX_APP_SERVER_METHODS.map(async (method) => {
        const response = await request(
          method,
          capabilityProbeParams(method, codexHome)
        );
        if (response.error) {
          if (isMethodNotFound(response.error)) {
            missingMethods.push(method);
          } else if (method === 'thread/start') {
            permissionProfileProblem = `Codex permission-profile probe failed: ${
              response.error.message ?? 'unknown error'
            }`;
          }
        } else if (method === 'thread/start') {
          permissionProfileProblem = permissionProfileProbeProblem(response.result, codexHome);
        }
      })
    );

    if (missingMethods.length > 0) {
      missingMethods.sort();
      return {
        ok: false,
        detail: `Missing methods: ${missingMethods.join(', ')}.`,
        missingMethods
      };
    }
    if (permissionProfileProblem) {
      return {
        ok: false,
        detail: permissionProfileProblem,
        incompatible: true
      };
    }
    return { ok: true, collaborationModes: await collaborationModes };
  } catch (error) {
    return {
      ok: false,
      detail: errorMessage(error)
    };
  } finally {
    reader.close();
    child.stdin.destroy();
    let cleanupFailure: unknown;
    try {
      if (isPortableProcessTreeRunning(child)) {
        await terminatePortableProcessTree(child, 'SIGTERM');
        if (!(await waitForPortableProcessTreeExit(child, 1_000))) {
          await terminatePortableProcessTree(child, 'SIGKILL');
          if (!(await waitForPortableProcessTreeExit(child, 1_000))) {
            throw new Error(
              `Codex capability probe process ${child.pid ?? '<unknown>'} did not exit after SIGKILL.`
            );
          }
        }
      }
    } catch (cause) {
      cleanupFailure = cause;
    }
    // On Windows taskkill only starts ending the launcher's children, and one may still hold
    // this directory as its working directory after cmd.exe exits; removal retries meanwhile.
    await fs.rm(codexHome, {
      recursive: true,
      force: true,
      maxRetries: process.platform === 'win32' ? 10 : 0,
      retryDelay: 100
    });
    if (cleanupFailure) throw cleanupFailure;
  }
}

function capabilityProbeParams(
  method: TaskMonkiCodexAppServerMethod,
  cwd: string
): Record<string, unknown> {
  switch (method) {
    case 'account/read':
      return { refreshToken: false };
    case 'model/list':
      return { cursor: null, limit: 1, includeHidden: false };
    case 'thread/start':
      return {
        cwd,
        config: {
          default_permissions: 'task_monki_capability_probe',
          permissions: {
            task_monki_capability_probe: {
              filesystem: { ':minimal': 'read', [cwd]: 'read' },
              network: { enabled: false }
            }
          },
          features: {
            multi_agent: false,
            multi_agent_v2: false,
            memories: false
          }
        },
        ephemeral: true
      };
    case 'thread/resume':
    case 'thread/read':
    case 'thread/fork':
      return { threadId: '__task_monki_capability_probe_missing_thread__' };
    case 'turn/start':
      return {
        threadId: '__task_monki_capability_probe_missing_thread__',
        input: [{ type: 'text', text: 'Task Monki App Server compatibility probe' }]
      };
    case 'turn/steer':
      return {
        threadId: '__task_monki_capability_probe_missing_thread__',
        input: [{ type: 'text', text: 'Task Monki App Server compatibility probe' }]
      };
    case 'turn/interrupt':
      return { threadId: '__task_monki_capability_probe_missing_thread__' };
  }
}

function permissionProfileProbeProblem(result: unknown, cwd: string): string | undefined {
  if (!result || typeof result !== 'object') {
    return 'Codex did not return permission-profile evidence for the compatibility probe.';
  }
  const response = result as {
    activePermissionProfile?: { id?: unknown; extends?: unknown } | null;
    runtimeWorkspaceRoots?: unknown;
  };
  if (
    response.activePermissionProfile?.id !== 'task_monki_capability_probe' ||
    response.activePermissionProfile.extends != null
  ) {
    return 'Codex did not activate the requested Task Monki permission profile.';
  }
  if (
    !Array.isArray(response.runtimeWorkspaceRoots) ||
    response.runtimeWorkspaceRoots.length !== 1 ||
    response.runtimeWorkspaceRoots[0] !== cwd
  ) {
    return 'Codex did not attest the requested Task Monki runtime workspace root.';
  }
  return undefined;
}

function isMethodNotFound(error: { code?: number; message?: string }): boolean {
  return (
    error.code === -32601 ||
    /method not found|unknown method|unsupported(?: method)?/i.test(error.message ?? '')
  );
}

function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'number'
  );
}

async function execFileText(
  executable: string,
  argv: string[],
  options: { cwd: string; environment?: NodeJS.ProcessEnv }
): Promise<string> {
  try {
    const { stdout, stderr } = await execFileOwnedPortable(executable, argv, {
      cwd: options.cwd,
      env: sanitizeEnvironment(
        options.environment ?? process.env,
        CODEX_ENVIRONMENT_POLICY.allowedKeys
      ),
      timeout: 10_000,
      maxBuffer: 1024 * 1024
    });
    return `${stdout}${stderr}`;
  } catch (error) {
    const maybeOutput = error as { stdout?: unknown; stderr?: unknown };
    return `${typeof maybeOutput.stdout === 'string' ? maybeOutput.stdout : ''}${
      typeof maybeOutput.stderr === 'string' ? maybeOutput.stderr : ''
    }`;
  }
}

async function pathCodexCandidates(
  pathEntries: string[] | undefined,
  environment: NodeJS.ProcessEnv
): Promise<string[]> {
  const entries = pathEntries ?? (environment.PATH ?? '').split(path.delimiter);
  const names = process.platform === 'win32' ? windowsExecutableNames('codex') : ['codex'];
  const candidates: string[] = [];
  for (const entry of entries) {
    if (!entry) {
      continue;
    }
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (await canAccess(candidate)) {
        candidates.push(candidate);
      }
    }
  }
  return candidates;
}

function windowsExecutableNames(base: string): string[] {
  const extensions = (process.env.PATHEXT ?? '.EXE;.CMD;.BAT')
    .split(';')
    .filter(Boolean);
  return [base, ...extensions.map((extension) => `${base}${extension.toLowerCase()}`)];
}

async function extensionCodexCandidates(extensionRoots: string[]): Promise<string[]> {
  const candidates: string[] = [];
  for (const root of extensionRoots) {
    let entries: string[];
    try {
      entries = await fs.readdir(root);
    } catch {
      continue;
    }
    for (const entry of entries.sort().reverse()) {
      if (!entry.startsWith('openai.chatgpt-')) {
        continue;
      }
      const binRoot = path.join(root, entry, 'bin');
      let platformDirs: string[];
      try {
        platformDirs = await fs.readdir(binRoot);
      } catch {
        continue;
      }
      for (const platformDir of platformDirs.sort().reverse()) {
        for (const name of process.platform === 'win32' ? windowsExecutableNames('codex') : ['codex']) {
          const candidate = path.join(binRoot, platformDir, name);
          if (await canAccess(candidate)) {
            candidates.push(candidate);
          }
        }
      }
    }
  }
  return candidates;
}

function defaultCodexAppBundleCandidates(): string[] {
  if (process.platform !== 'darwin') {
    return [];
  }
  return [
    '/Applications/Codex.app/Contents/Resources/codex',
    path.join(os.homedir(), 'Applications/Codex.app/Contents/Resources/codex')
  ];
}

function defaultExtensionRoots(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const userProfile = process.env.USERPROFILE ?? home;
    return [
      path.join(userProfile, '.vscode', 'extensions'),
      path.join(userProfile, '.cursor', 'extensions'),
      path.join(userProfile, '.windsurf', 'extensions')
    ];
  }
  return [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.windsurf', 'extensions')
  ];
}

async function resolveExecutableCandidate(
  executable: string,
  environment: NodeJS.ProcessEnv
): Promise<string | undefined> {
  if (path.isAbsolute(executable) || executable.includes(path.sep)) {
    return executable;
  }
  const entries = (environment.PATH ?? '').split(path.delimiter);
  const names = process.platform === 'win32' ? windowsExecutableNames(executable) : [executable];
  for (const entry of entries) {
    if (!entry) {
      continue;
    }
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (await canAccess(candidate)) {
        return candidate;
      }
    }
  }
  return executable;
}

async function candidateKey(executable: string): Promise<string> {
  try {
    return await fs.realpath(executable);
  } catch {
    return path.resolve(executable);
  }
}

async function canAccess(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate);
    return true;
  } catch {
    return false;
  }
}

function formatResolutionError(diagnostics: CodexRuntimeProbeResult[]): string {
  if (diagnostics.length === 0) {
    return (
      `No Codex executable candidates were found. Install Codex or set ` +
      `${TASK_MONKI_CODEX_BIN_ENV} to a Codex CLI with App Server support.`
    );
  }
  const detail = diagnostics
    .map((result) => {
      const version = result.version ? ` ${result.version}` : '';
      return `- ${result.candidate.executable}${version} (${result.candidate.source}): ${result.detail}`;
    })
    .join('\n');
  return `No compatible Codex App Server runtime was found.\n${detail}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForSpawn(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
}
