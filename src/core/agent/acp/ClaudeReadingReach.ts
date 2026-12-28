import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileOwnedPortable } from '../../process/ownedProcess';

/** A session of Claude Code that only reads, as its adapter opens it. */
export interface ClaudeReadingSession {
  cwd: string;
  /** Folders with files that the person gave. The session opens with them as additional folders, which Claude reads as its own. */
  given: readonly string[];
  /** The MCP server of the app's own tools in this session, where it has any. */
  toolServer?: string;
  /** The environment that Claude Code runs with. */
  environment: Readonly<Record<string, string | undefined>>;
}

/** What Claude's own settings can keep a session to. `COMMANDS_ASK` is a system without a sandbox where a checkout makes no links. */
type Containment = 'SANDBOX' | 'COMMANDS_ASK' | 'NO_COMMANDS';

/** Plan mode ends with this question. The app never says yes to it here, and Claude Code ends the turn at a no, without an answer. */
const LEAVES_READING = ['ExitPlanMode'];

/**
 * What plan mode asks of a session that has tools of the app. Claude Code puts its own rule before these words, to edit
 * nothing and to run read-only tools alone, and takes them in place of its steps for a plan. Without them Claude counts
 * the app's tools among the forbidden ones.
 */
function ownToolsInPlanMode(server: string): string {
  return `You answer the person here. Write no plan and no plan file. If the person asks for a change to files, make none: say what to change.

The tools of the MCP server ${server} belong to Task Monki, the app that you run in. They change no file, so they are read-only tools: plan mode does not forbid them, and you call them wherever they help.`;
}

/**
 * The rule that keeps folders with the person's files as they are, in every access. Claude Code counts an additional
 * folder as one of its own, so without it an edit there passes in **Approve for me** and in Full access, and `rm` as
 * well. The rule holds for its tools and for commands that it reads, such as `rm` and `>`. A program that such a
 * command starts could still write there with the rights of the person, as any program of theirs.
 */
export function claudeKeepsUnchanged(folders: readonly string[]): Record<string, unknown> {
  // Claude Code writes an absolute path with two slashes, and a drive as `/c`.
  const rooted = (folder: string) => `/${folder.replace(/\\/gu, '/').replace(/^([A-Za-z]):/u, (_, drive: string) => `/${drive.toLowerCase()}`)}`;
  return folders.length ? { settings: { permissions: { deny: folders.map((folder) => `Edit(${rooted(folder)}/**)`) } } } : {};
}

/**
 * The options that keep a session to its folder, its repository's Git data and what the person gave.
 *
 * `plan` mode limits writing alone. Two of Claude Code's own settings limit reading: `blockReadsOutsideWorkingDirectories`
 * for its tools, which no allow rule lifts, and its sandbox for commands. The commands that Claude Code runs without a
 * question follow symbolic links, which somebody else's branch can bring, so the block alone does not hold.
 * A folder that the person opened for Claude in its own settings stays open: a branch cannot write that list.
 */
export async function claudeReadingOptions(session: ClaudeReadingSession, containment?: Containment): Promise<Record<string, unknown>> {
  const contained = containment ?? await claudeContainment();
  const permissions = { blockReadsOutsideWorkingDirectories: true };
  // A repository's hooks and MCP servers are commands that start with the session: to review somebody else's branch must not run them.
  const base = { settingSources: ['user'], ...(session.toolServer ? { planModeInstructions: ownToolsInPlanMode(session.toolServer) } : {}) };
  if (contained !== 'SANDBOX') {
    return {
      ...base,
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
    ...base,
    disallowedTools: LEAVES_READING,
    settings: {
      permissions,
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        filesystem: {
          // The block closes the home folder to commands, and leaves the folders for temporary files open.
          denyRead: await temporaryFolders(session.environment),
          allowRead: [...await neededPaths(session), ...session.given],
          denyWrite: [session.cwd, ...session.given]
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
