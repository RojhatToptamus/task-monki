import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { agentGitEnvironment, configureAgentGitHostFolder } from './gitHostCredentials';

/**
 * Opt-in check with the machine's own gh and glab, which a stand-in cannot replace: whether they ask
 * the system's keychain is theirs to decide. TASK_MONKI_REAL_GIT_HOST_CLIS=1 runs it where the person
 * is signed in. It only reads, and compares without ever printing a token.
 */
const enabled = process.env.TASK_MONKI_REAL_GIT_HOST_CLIS === '1';
const signIn = (command: readonly [string, ...string[]], env: NodeJS.ProcessEnv): string | undefined => {
  try {
    return execFileSync(command[0], command.slice(1), { env: { ...process.env, HOME: os.userInfo().homedir, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).trim();
  } catch {
    return undefined;
  }
};

describe.skipIf(!enabled).each([
  ['gh', ['gh', 'auth', 'token', '--hostname', 'github.com']],
  ['glab', ['glab', 'config', 'get', 'token', '--host', 'gitlab.com']]
] as const)('the machine\'s own %s in an agent\'s environment', (_name, command) => {
  afterEach(() => configureAgentGitHostFolder(undefined));

  it('finds no sign-in of the person\'s, in its own files or in the keychain', async (context) => {
    await configureAgentGitHostFolder(`${await testDirectory('tm-agent-cli-')}/agent-git-host`);
    const own = signIn(command, {});
    if (!own) return context.skip();
    const agents = signIn(command, agentGitEnvironment(undefined));
    // Compared as booleans, so a failure prints no token.
    expect(agents === own).toBe(false);
    expect(agents === agentGitEnvironment(undefined).GH_TOKEN).toBe(true);
  });
});
