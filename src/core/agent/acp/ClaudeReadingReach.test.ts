import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { claudeConnectionSessionMeta } from './AcpConnectionLaunch';
import { claudeKeepsUnchanged, claudeReadingOptions, joinClaudeCodeOptions } from './ClaudeReadingReach';

interface Options {
  disallowedTools?: string[];
  managedSettings?: { sandbox: Record<string, unknown> };
  settings: {
    useAutoModeDuringPlan?: boolean;
    permissions: { blockReadsOutsideWorkingDirectories: boolean };
    sandbox: { enabled: boolean; allowUnsandboxedCommands?: boolean; failIfUnavailable?: boolean; filesystem?: { denyRead: string[]; allowRead: string[]; denyWrite: string[] } };
  };
}

/** A home with a repository and a linked worktree of it. */
async function home() {
  const root = await fs.realpath(await testDirectory('task-monki-claude-reach-'));
  const at = (...names: string[]) => path.join(root, ...names);
  await fs.mkdir(at('work', 'repository'), { recursive: true });
  const git = (...argv: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...argv], { cwd: at('work', 'repository'), stdio: 'pipe' });
  git('init', '--quiet');
  git('commit', '--quiet', '--allow-empty', '-m', 'First');
  git('worktree', 'add', '--quiet', at('work', 'tree'));
  const read = async (containment: 'SANDBOX' | 'COMMANDS_ASK' | 'NO_COMMANDS' = 'SANDBOX', given: string[] = []) =>
    await claudeReadingOptions({ cwd: at('work', 'tree'), given, environment: { HOME: root } }, containment) as unknown as Options;
  return { at, read };
}

describe('claudeReadingOptions', () => {
  it('keeps the tools and the commands to the folder, with the Git data of a linked worktree and the files that the person gave', async () => {
    const { at, read } = await home();
    const { settings, managedSettings, disallowedTools } = await read('SANDBOX', [at('given')]);
    expect(settings.permissions).toEqual({ blockReadsOutsideWorkingDirectories: true });
    // No command changes the folder that it reads, nor the person's files.
    expect(settings.sandbox.filesystem!.denyWrite).toEqual([at('work', 'tree'), at('given')]);
    // A sandbox that does not start ends the session, and no command and no setting of the person leaves it.
    expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
    expect(managedSettings).toEqual({ sandbox: { allowManagedExcludedCommandsOnly: true } });
    expect(settings.sandbox.filesystem!.allowRead).toEqual(expect.arrayContaining([at('work', 'tree'), at('work', 'repository', '.git'), at('given')]));
    expect(settings.sandbox.filesystem!.allowRead).not.toContain(at('work', 'repository'));
    // Its answer would end the turn before the agent said anything.
    expect(disallowedTools).toEqual(['ExitPlanMode']);
  });

  it.each(['SANDBOX', 'NO_COMMANDS'] as const)('says in plan mode that the app\'s tools may run, only where the session has them: %s', async (containment) => {
    const { at } = await home();
    const options = (toolServer?: string) => claudeReadingOptions({ cwd: at('work', 'tree'), given: [], ...(toolServer ? { toolServer } : {}), environment: { HOME: at() } }, containment);
    expect(await options()).not.toHaveProperty('planModeInstructions');
    const { planModeInstructions, ...rest } = await options('task-monki-preview-tools');
    expect(planModeInstructions).toContain('task-monki-preview-tools');
    // Words alone: the session can do nothing more than one without tools.
    expect(rest).toEqual(await options());
  });

  it('runs no command where no sandbox can hold one, and still lets Claude read and search the web', async () => {
    const { read } = await home();
    const { settings, disallowedTools } = await read('NO_COMMANDS');
    expect(disallowedTools).toEqual(expect.arrayContaining(['Bash', 'PowerShell']));
    expect(settings).toMatchObject({ useAutoModeDuringPlan: false, permissions: { blockReadsOutsideWorkingDirectories: true, allow: expect.arrayContaining(['WebFetch', 'WebSearch']) } });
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

it('keeps the folders with the person\'s files unchanged, written as Claude Code writes an absolute path', () => {
  expect(claudeKeepsUnchanged(['/Users/a b/files', 'C:\\Users\\a\\files'])).toEqual({ settings: { permissions: { deny: ['Edit(//Users/a b/files/**)', 'Edit(//c/Users/a/files/**)'] } } });
  expect(claudeKeepsUnchanged([])).toEqual({});
});
