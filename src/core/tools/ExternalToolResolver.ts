import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExternalExecutablePathSettings } from '../../shared/agent';
import type {
  ExternalToolId,
  ExternalToolInstall,
  ExternalToolProbeResult,
  ExternalToolResolutionSource,
  ExternalToolStatusReport,
  TestExternalToolRequest
} from '../../shared/contracts';
import { execFileOwnedPortable } from '../process/ownedProcess';
import { UserFacingError } from '../../shared/userFacingError';

const TOOL_DEFINITIONS: Record<
  ExternalToolId,
  {
    label: string;
    command: string;
    required: boolean;
    versionArgs: string[];
    envVar: string;
    settingKey: keyof ExternalExecutablePathSettings;
  }
> = {
  git: {
    label: 'Git',
    command: 'git',
    required: true,
    versionArgs: ['--version'],
    envVar: 'TASK_MANAGER_GIT_PATH',
    settingKey: 'gitExecutablePath'
  }
};

export interface ExternalToolResolverOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  overrides?: Partial<Record<ExternalToolId, string | null | undefined>>;
}

export class ExternalToolResolver {
  constructor(private readonly options: ExternalToolResolverOptions = {}) {}

  async getStatus(settings: ExternalExecutablePathSettings): Promise<ExternalToolStatusReport> {
    return {
      tools: { git: await this.probe('git', settings) },
      refreshedAt: new Date().toISOString()
    };
  }

  probe(
    tool: ExternalToolId,
    settings: ExternalExecutablePathSettings,
    request: TestExternalToolRequest = { tool }
  ): Promise<ExternalToolProbeResult> {
    const definition = TOOL_DEFINITIONS[tool];
    const configured = resolveConfiguredExecutable({
      tool,
      settings,
      request,
      env: this.options.env ?? process.env,
      overrides: this.options.overrides
    });
    return probeExecutable({
      tool,
      label: definition.label,
      required: definition.required,
      executable: configured.executable,
      configuredPath: configured.configuredPath,
      source: configured.source,
      versionArgs: definition.versionArgs,
      cwd: this.options.cwd ?? process.cwd(),
      env: this.options.env ?? process.env
    });
  }
}

export async function probeExecutable(input: {
  tool: ExternalToolId;
  label: string;
  required: boolean;
  executable: string;
  configuredPath: string | null;
  source: ExternalToolResolutionSource;
  versionArgs: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}): Promise<ExternalToolProbeResult> {
  let resolvedPath: string | null = null;
  try {
    resolvedPath = await resolveExecutablePath(input.executable, input.env);
    // Without Apple's tools, `/usr/bin/git` is a stub that opens their installer: it is not run to ask.
    if (resolvedPath === APPLE_GIT && !(await hasAppleTools(input.env))) {
      resolvedPath = null;
      throw Object.assign(new UserFacingError('Git is not installed.'), { code: 'ENOENT' });
    }
    const { stdout, stderr } = await execFileOwnedPortable(
      resolvedPath ?? input.executable,
      input.versionArgs,
      {
        cwd: input.cwd,
        env: input.env,
        timeout: 10_000,
        maxBuffer: 1024 * 1024
      }
    );
    return {
      tool: input.tool,
      label: input.label,
      required: input.required,
      source: input.source,
      configuredPath: input.configuredPath,
      executable: input.executable,
      resolvedPath,
      status: 'ok',
      version: firstOutputLine(stdout || stderr),
      error: null
    };
  } catch (error) {
    return {
      tool: input.tool,
      label: input.label,
      required: input.required,
      source: input.source,
      configuredPath: input.configuredPath,
      executable: input.executable,
      resolvedPath,
      status: isMissing(error) ? 'missing' : 'error',
      version: null,
      error: describeProbeError(error, input.executable),
      ...(isMissing(error) && input.source === 'auto' ? { install: await gitInstall(input.env) } : {})
    };
  }
}

const APPLE_GIT = process.platform === 'darwin' ? '/usr/bin/git' : undefined;
const GIT_PAGE = 'https://git-scm.com/downloads';
const LINUX_PACKAGE_COMMANDS = [
  ['apt-get', 'sudo apt-get install -y git'],
  ['dnf', 'sudo dnf install -y git'],
  ['pacman', 'sudo pacman -S --noconfirm git'],
  ['zypper', 'sudo zypper install -y git']
] as const;

/** Whether Apple's command line tools are there, which hold the Git that `/usr/bin/git` starts. */
async function hasAppleTools(env: NodeJS.ProcessEnv): Promise<boolean> {
  const { stdout } = await execFileOwnedPortable('/usr/bin/xcode-select', ['-p'], { env, timeout: 10_000 }).catch(() => ({ stdout: '' }));
  return stdout.trim() !== '' && fs.access(stdout.trim()).then(() => true, () => false);
}

/** Opens Apple's installer for its command line tools, Git among them. */
export async function openAppleToolsInstaller(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await execFileOwnedPortable('/usr/bin/xcode-select', ['--install'], { env, timeout: 30_000 }).catch((error: unknown) => {
    throw new UserFacingError('The installer did not open. Run xcode-select --install in Terminal.', { cause: error });
  });
}

async function gitInstall(env: NodeJS.ProcessEnv): Promise<ExternalToolInstall> {
  if (process.platform === 'darwin') return { kind: 'SYSTEM_DIALOG' };
  if (process.platform === 'linux') {
    for (const [manager, command] of LINUX_PACKAGE_COMMANDS) {
      if (await resolveExecutablePath(manager, env)) return { kind: 'PAGE', url: GIT_PAGE, command };
    }
  }
  return { kind: 'PAGE', url: GIT_PAGE };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function describeProbeError(error: unknown, executable: string): string {
  if (isMissing(error)) {
    return `${executable} was not found.`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function resolveConfiguredExecutable(input: {
  tool: ExternalToolId;
  settings: ExternalExecutablePathSettings;
  request?: TestExternalToolRequest;
  env: NodeJS.ProcessEnv;
  overrides?: Partial<Record<ExternalToolId, string | null | undefined>>;
}): {
  executable: string;
  configuredPath: string | null;
  source: ExternalToolResolutionSource;
} {
  const definition = TOOL_DEFINITIONS[input.tool];
  const requestedPath =
    input.request && 'executablePath' in input.request
      ? normalizePath(input.request.executablePath)
      : undefined;
  if (requestedPath !== undefined) {
    if (requestedPath) {
      return {
        executable: requestedPath,
        configuredPath: requestedPath,
        source: 'override'
      };
    }
  }

  const envPath = normalizePath(input.env[definition.envVar]);
  if (envPath) {
    return {
      executable: envPath,
      configuredPath: envPath,
      source: 'env'
    };
  }

  const overridePath = normalizePath(input.overrides?.[input.tool]);
  if (overridePath) {
    return {
      executable: overridePath,
      configuredPath: overridePath,
      source: 'override'
    };
  }

  const settingsPath = normalizePath(input.settings[definition.settingKey]);
  if (settingsPath) {
    return {
      executable: settingsPath,
      configuredPath: settingsPath,
      source: 'settings'
    };
  }

  return {
    executable: definition.command,
    configuredPath: null,
    source: 'auto'
  };
}

async function resolveExecutablePath(
  executable: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  if (path.isAbsolute(executable) || executable.includes(path.sep)) {
    return executable;
  }

  const pathEntries = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const names = candidateExecutableNames(executable, env);
  for (const entry of pathEntries) {
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (await isExecutable(candidate)) {
        return process.platform === 'win32' ? fs.realpath(candidate) : candidate;
      }
    }
  }
  return null;
}

function candidateExecutableNames(executable: string, env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== 'win32' || path.extname(executable)) {
    return [executable];
  }
  const extensions = (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean);
  return [executable, ...extensions.map((extension) => `${executable}${extension}`)];
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function firstOutputLine(output: string): string | null {
  return output.trim().split(/\r?\n/)[0]?.trim() || null;
}

function normalizePath(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
