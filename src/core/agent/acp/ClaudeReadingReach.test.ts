import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { claudeConnectionSessionMeta } from './AcpConnectionLaunch';
import { claudeReadingOptions, joinClaudeCodeOptions } from './ClaudeReadingReach';

interface Options {
  disallowedTools?: string[];
  managedSettings?: { sandbox: Record<string, unknown> };
  settings: {
    useAutoModeDuringPlan?: boolean;
    permissions: { blockReadsOutsideWorkingDirectories: boolean; blockReadsExemptPaths?: string[]; workingDirectoriesExclude?: string[]; deny?: string[] };
    sandbox: { enabled: boolean; allowUnsandboxedCommands?: boolean; failIfUnavailable?: boolean; filesystem?: { denyRead: string[]; allowRead: string[] } };
  };
}

/** A home with a repository and a linked worktree of it, and the person's Claude settings. */
async function home(settings?: unknown) {
  const root = await fs.realpath(await testDirectory('task-monki-claude-reach-'));
  const at = (...names: string[]) => path.join(root, ...names);
  await fs.mkdir(at('work', 'repository'), { recursive: true });
  await fs.mkdir(at('work', 'private'), { recursive: true });
  await fs.mkdir(at('keys'));
  await fs.mkdir(at('.claude'));
  const git = (...argv: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...argv], { cwd: at('work', 'repository'), stdio: 'pipe' });
  git('init', '--quiet');
  git('commit', '--quiet', '--allow-empty', '-m', 'First');
  git('worktree', 'add', '--quiet', at('work', 'tree'));
  if (settings !== undefined) await fs.writeFile(at('.claude', 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  const read = async (containment: 'SANDBOX' | 'COMMANDS_ASK' | 'NO_COMMANDS' = 'SANDBOX', given: string[] = []) =>
    await claudeReadingOptions({ cwd: at('work', 'tree'), given, environment: { HOME: root } }, containment) as unknown as Options;
  return { at, read };
}

describe('claudeReadingOptions', () => {
  it('keeps the tools and the commands to the folder, with the Git data of a linked worktree and the files that the person gave', async () => {
    const { at, read } = await home();
    const { settings, managedSettings, disallowedTools } = await read('SANDBOX', [at('given')]);
    expect(settings.permissions).toEqual({ blockReadsOutsideWorkingDirectories: true, blockReadsExemptPaths: [at('given')] });
    // A sandbox that does not start ends the session, and no command and no setting of the person leaves it.
    expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
    expect(managedSettings).toEqual({ sandbox: { allowManagedExcludedCommandsOnly: true } });
    expect(settings.sandbox.filesystem!.allowRead).toEqual(expect.arrayContaining([at('work', 'tree'), at('work', 'repository', '.git')]));
    expect(settings.sandbox.filesystem!.allowRead).not.toContain(at('work', 'repository'));
    // Its answer would end the turn before the agent said anything.
    expect(disallowedTools).toEqual(['ExitPlanMode']);
  });

  it.each([
    ['for every session', (folder: string) => ({ permissions: { additionalDirectories: [folder] } })],
    ['for the sandbox', (folder: string) => ({ sandbox: { filesystem: { allowRead: [folder] } } })]
  ])('closes a folder again that the person opened %s', async (_, open) => {
    const { at, read } = await home(open('~/keys'));
    const { permissions, sandbox } = (await read()).settings;
    expect(permissions.deny!.some((rule) => rule.includes('/keys/**'))).toBe(true);
    expect(sandbox.filesystem!.denyRead).toContain(path.join(at('keys'), '*'));
  });

  // A closed folder closes what is in it, also the session's own, so no folder on the way to it can be in the list.
  it.each(['~', '../..', '~/wor*'])('closes what stands beside the session where the person opened a folder that holds it: %s', async (folder) => {
    const { at, read } = await home({ permissions: { additionalDirectories: [folder] }, sandbox: { filesystem: { allowRead: [folder] } } });
    const { permissions, sandbox } = (await read()).settings;
    expect(permissions.workingDirectoriesExclude).toEqual(expect.arrayContaining([at('keys'), at('work', 'private'), at('.claude')]));
    for (const own of [at('work', 'tree'), at('work', 'repository', '.git')]) {
      expect(permissions.workingDirectoriesExclude!.filter((entry) => own === entry || own.startsWith(entry + path.sep))).toEqual([]);
    }
    expect(sandbox.filesystem!.denyRead).toEqual(expect.arrayContaining(permissions.workingDirectoriesExclude!));
  });

  it('runs no command where the person opened the whole disk, which no list closes beside the session', async () => {
    const { at, read } = await home({ permissions: { additionalDirectories: [path.parse(process.cwd()).root] } });
    const { settings, disallowedTools } = await read();
    expect(disallowedTools).toContain('Bash');
    expect(settings.permissions.workingDirectoriesExclude).toContain(at());
  });

  it('runs no command where no sandbox can hold one, and still lets Claude read and search the web', async () => {
    const { read } = await home();
    const { settings, disallowedTools } = await read('NO_COMMANDS');
    expect(disallowedTools).toEqual(expect.arrayContaining(['Bash', 'PowerShell']));
    expect(settings).toMatchObject({ useAutoModeDuringPlan: false, permissions: { blockReadsOutsideWorkingDirectories: true, allow: expect.arrayContaining(['WebFetch', 'WebSearch']) } });
  });

  it('opens a session with a settings file that Claude Code cannot read either', async () => {
    const { read } = await home('{ "permissions": ');
    expect((await read()).settings.permissions).toEqual({ blockReadsOutsideWorkingDirectories: true });
  });
});

it('adds to what a connection pins, and replaces none of it', async () => {
  const { read } = await home();
  const pinned = (claudeConnectionSessionMeta('claude-plan') as { claudeCode: { options: { settings: object; managedSettings: object } } }).claudeCode.options;
  const reading = await read('NO_COMMANDS');
  const joined = joinClaudeCodeOptions(pinned, { disallowedTools: ['Monitor'] }, { ...reading });
  expect(joined).toMatchObject({ settings: { ...pinned.settings, ...reading.settings }, managedSettings: pinned.managedSettings });
  expect(joined.disallowedTools).toEqual(['Monitor', ...reading.disallowedTools!]);
});
