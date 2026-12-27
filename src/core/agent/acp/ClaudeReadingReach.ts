import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileOwnedPortable } from '../../process/ownedProcess';

/** A session of Claude Code that only reads, as its adapter opens it. */
export interface ClaudeReadingSession {
  cwd: string;
  /** Files and folders outside `cwd` that the person gave: Claude's reading tools may open them. */
  given: readonly string[];
  /** The environment that Claude Code runs with. */
  environment: Readonly<Record<string, string | undefined>>;
}

/** What Claude's own settings can keep a session to. `COMMANDS_ASK` is a system without a sandbox where a checkout makes no links. */
type Containment = 'SANDBOX' | 'COMMANDS_ASK' | 'NO_COMMANDS';

/** Plan mode ends with this question. The app never says yes to it here, and Claude Code ends the turn at a no, without an answer. */
const LEAVES_READING = ['ExitPlanMode'];

/**
 * The options that keep a session to its folder, its repository's Git data and what the person gave.
 *
 * `plan` mode limits writing alone. Two of Claude Code's own settings limit reading: `blockReadsOutsideWorkingDirectories`
 * for its tools, which no allow rule lifts, and its sandbox for commands. The commands that Claude Code runs without a
 * question follow symbolic links, which somebody else's branch can bring, so the block alone does not hold.
 */
export async function claudeReadingOptions(session: ClaudeReadingSession, containment?: Containment): Promise<Record<string, unknown>> {
  const needed = await neededPaths(session);
  const { named, beside, tooMany } = await openedByPerson(session, needed);
  const contained = tooMany ? 'NO_COMMANDS' : containment ?? await claudeContainment();
  const permissions = {
    blockReadsOutsideWorkingDirectories: true,
    ...(session.given.length ? { blockReadsExemptPaths: session.given } : {}),
    ...(beside.length ? { workingDirectoriesExclude: beside } : {}),
    ...(named.length ? { deny: named.flatMap((folder) => ['', '/*', '/**'].map((inside) => `Read(${rulePath(folder)}${inside})`)) } : {})
  };
  // A repository's hooks and MCP servers are commands that start with the session: to review somebody else's branch must not run them.
  const settingSources = ['user'];
  if (contained !== 'SANDBOX') {
    return {
      settingSources,
      disallowedTools: [...LEAVES_READING, 'PowerShell', ...(contained === 'NO_COMMANDS' ? ['Bash'] : [])],
      settings: {
        // Where nothing contains a command, Claude does not approve one by itself. The web and its own helpers need that approval too, so they are named.
        useAutoModeDuringPlan: false,
        permissions: { ...permissions, allow: ['WebFetch', 'WebSearch', 'Agent'] },
        sandbox: { enabled: false }
      }
    };
  }
  return {
    settingSources,
    disallowedTools: LEAVES_READING,
    settings: {
      permissions,
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        filesystem: {
          // The block closes the home folder to commands, and leaves the folders for temporary files open.
          // A folder that the person named wins over the same folder here, and not over what is in it.
          denyRead: [...new Set([...await temporaryFolders(session.environment), ...beside, ...named.map((folder) => path.join(folder, '*'))])],
          allowRead: needed,
          denyWrite: [session.cwd]
        }
      }
    },
    // The person's `excludedCommands` would run outside the sandbox.
    managedSettings: { sandbox: { allowManagedExcludedCommandsOnly: true } }
  };
}

let linuxSandbox: Promise<boolean> | undefined;

/** Claude Code has no sandbox on Windows, and on Linux it needs `bubblewrap` and `socat`. */
async function claudeContainment(): Promise<Containment> {
  if (process.platform === 'darwin') return 'SANDBOX';
  // Git writes a branch's links as plain files on Windows, unless the person turned links on.
  if (process.platform === 'win32') return 'COMMANDS_ASK';
  linuxSandbox ??= Promise.all([
    execFileOwnedPortable('bwrap', ['--ro-bind', '/', '/', '--unshare-user', '--unshare-net', '/bin/true'], { timeout: 10_000 }),
    execFileOwnedPortable('socat', ['-V'], { timeout: 10_000 })
  ]).then(() => true, () => false);
  if (await linuxSandbox) return 'SANDBOX';
  // The person can install them while the app runs.
  linuxSandbox = undefined;
  return 'NO_COMMANDS';
}

function settingsFolder(environment: ClaudeReadingSession['environment']): string {
  return environment.CLAUDE_CONFIG_DIR || path.join(homeFolder(environment), '.claude');
}

function homeFolder(environment: ClaudeReadingSession['environment']): string {
  return environment.HOME || environment.USERPROFILE || os.homedir();
}

async function temporaryFolders(environment: ClaudeReadingSession['environment']): Promise<string[]> {
  const folders = await Promise.all([environment.TMPDIR || os.tmpdir(), '/tmp', '/var/tmp'].map(resolved));
  return [...new Set(folders)];
}

/** What a command of a contained session still reads: its folder, Git's data and settings, where Claude Code keeps long output, and the cache that macOS starts Git with. */
async function neededPaths(session: ClaudeReadingSession): Promise<string[]> {
  const home = homeFolder(session.environment);
  return [
    ...await sessionFolders(session.cwd),
    path.join(home, '.gitconfig'), path.join(home, '.config', 'git'),
    path.join(await resolved('/tmp'), `claude-${os.userInfo().uid}`, await folderName(session.cwd)),
    ...(process.platform === 'darwin' ? [path.join(await resolved(session.environment.TMPDIR || os.tmpdir()), 'xcrun_db')] : [])
  ];
}

/** The folders where a system keeps what belongs to people. */
async function dataFolders(environment: ClaudeReadingSession['environment']): Promise<string[]> {
  const folders = [homeFolder(environment), '/Users', '/home', '/root', '/Volumes', '/mnt', '/media', '/srv'];
  return [...new Set([...await Promise.all(folders.map(resolved)), ...await temporaryFolders(environment)])];
}

/** The name that Claude Code gives a folder of its own for the sessions of one working folder. */
async function folderName(cwd: string): Promise<string> {
  return (await resolved(cwd)).replace(/[^a-zA-Z0-9]/gu, '-');
}

/** The session's folder and, for a linked worktree, the Git data of its repository. */
async function sessionFolders(cwd: string): Promise<string[]> {
  const folder = await resolved(cwd);
  const link = await fs.readFile(path.join(folder, '.git'), 'utf8').catch(() => '');
  const gitFolder = /^gitdir: (.+)$/mu.exec(link)?.[1];
  if (!gitFolder) return [folder];
  const own = await resolved(path.resolve(folder, gitFolder));
  const common = await fs.readFile(path.join(own, 'commondir'), 'utf8').catch(() => '.');
  return [folder, own, await resolved(path.resolve(own, common.trim()))];
}

/** Each command takes longer with them: 0.2 seconds for 200 closed paths, and 2 seconds for 900. */
const MOST_CLOSED_PATHS = 500;

/**
 * What the person's own settings would open again. They can name folders for every session (`additionalDirectories`)
 * and for the sandbox (`allowRead`), and both lists only grow with ours. A `named` folder is closed whole. One that holds
 * the session's folder or its Git data cannot be, so `beside` is what stands beside the way to them. Where that is
 * `tooMany`, or the whole disk, only the reading tools can be kept inside, by the first step of that way.
 */
async function openedByPerson(session: ClaudeReadingSession, needed: readonly string[]): Promise<{ named: string[]; beside: string[]; tooMany: boolean }> {
  const named = new Set<string>();
  const beside = new Set<string>();
  const first = new Set<string>();
  const kept = await Promise.all([...needed, ...session.given].map(resolved));
  const holds = (folder: string) => kept.some((entry) => within(entry, folder));
  // A folder that cannot be listed cannot be read by the agent either: it runs as the same person.
  const inside = async (folder: string) => (await fs.readdir(folder).catch(() => [])).map((name) => path.join(folder, name));
  const closeBeside = async (folder: string): Promise<void> => {
    for (const entry of await inside(folder)) {
      if (beside.size > MOST_CLOSED_PATHS) return;
      if (kept.some((own) => within(entry, own))) continue;
      if (holds(entry)) await closeBeside(entry);
      else beside.add(entry);
    }
  };
  let wholeDisk = false;
  for (const folder of await openedFolders(path.join(settingsFolder(session.environment), 'settings.json'), session)) {
    if (kept.some((entry) => within(folder, entry))) continue;
    if (folder === path.parse(folder).root) {
      wholeDisk = true;
      for (const entry of await dataFolders(session.environment)) first.add(entry);
    } else if (holds(folder)) {
      for (const entry of await inside(folder)) first.add(entry);
      await closeBeside(folder);
    } else {
      named.add(folder);
    }
  }
  const tooMany = wholeDisk || beside.size > MOST_CLOSED_PATHS;
  return { named: [...named].sort(), beside: [...tooMany ? first : beside].sort(), tooMany };
}

async function openedFolders(settingsFile: string, { cwd, environment }: ClaudeReadingSession): Promise<string[]> {
  let stored: { permissions?: { additionalDirectories?: unknown }; sandbox?: { filesystem?: { allowRead?: unknown } } } | null;
  try {
    stored = JSON.parse((await fs.readFile(settingsFile, 'utf8')).replace(/^\ufeff/u, ''));
  } catch {
    // Claude Code takes nothing from a file that is missing or no JSON.
    return [];
  }
  const entries = [stored?.permissions?.additionalDirectories, stored?.sandbox?.filesystem?.allowRead]
    .flatMap((list) => Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string' && entry !== '') : [])
    // A pattern opens no more than the folder that it starts in. It can also be a plain name with such a character.
    .flatMap((entry) => /[*?[{]/u.test(entry) ? [entry, path.dirname(`${entry.split(/[*?[{]/u)[0]}x`)] : [entry]);
  const folders = await Promise.all(entries.map((entry) => resolved(path.resolve(cwd,
    entry.replace(/^~(?=$|[\\/])/u, () => homeFolder(environment)).replace(/^\/\//u, '/')))));
  return [...new Set(folders)];
}

/** A path as a permission rule writes it: absolute from `//`, with any character that a pattern reads otherwise matched as one of any. */
function rulePath(entry: string): string {
  const slashed = entry.replace(/^([a-zA-Z]):/u, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll(path.sep, '/');
  return `/${slashed.replace(/[*?[\]{}()!\\]/gu, '?')}`;
}

function within(entry: string, folder: string): boolean {
  const relative = path.relative(folder, entry);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function resolved(entry: string): Promise<string> {
  return fs.realpath(entry).catch(() => path.resolve(entry));
}

/** Joins what several owners set for a session: lists and settings of the same name grow, and a later single value wins. */
export function joinClaudeCodeOptions(...parts: Array<Readonly<Record<string, unknown>> | undefined>): Record<string, unknown> {
  const joined: Record<string, unknown> = {};
  for (const [name, value] of parts.flatMap((part) => Object.entries(part ?? {}))) {
    const before = joined[name];
    joined[name] = Array.isArray(before) && Array.isArray(value)
      ? [...before, ...value]
      : isOptions(before) && isOptions(value) ? joinClaudeCodeOptions(before, value) : value;
  }
  return joined;
}

function isOptions(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
