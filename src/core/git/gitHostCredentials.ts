import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { currentGitHostCredential } from '../githost/GitHostLender';

/** No prompt: an empty GIT_ASKPASS is no program, so with prompts off a missing credential fails at once. */
const NO_PROMPT = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' } as const;

/**
 * What Git leaves to the system unless it is asked: the objects and references that a command writes. Without it a
 * power cut in the next half minute leaves a branch that names a commit without content. `batch` flushes all
 * objects of a command at once.
 */
const ON_THE_DISK: Array<[string, string]> = [['core.fsync', 'loose-object,reference'], ['core.fsyncMethod', 'batch']];

/**
 * What every Git command Task Monki runs gains, on every host, after the `configCount`
 * configuration entries its environment carries: every credential helper the system, the user or
 * a repository names cleared, and no prompt, so a command outside a loan has no credential at all.
 * In a loan (`withGitHostLoan`), a `fetch`, `push` or `ls-remote` (`loaned`) gets the token on
 * descriptor 3, a pipe its launcher writes and closes, and runs as `loanConnection` says, in the C
 * locale, so the words Task Monki reads in its errors are Git's own. No other command gets either:
 * commits and merges run the person's hooks.
 */
export function gitCommandCredentials(
  input: { configCount: string | undefined; loaned: boolean; writes?: boolean }
): { env: NodeJS.ProcessEnv; descriptor3?: string; urls?: readonly string[] } {
  const credential = input.loaned ? currentGitHostCredential() : undefined;
  const entries: Array<[string, string]> = [['credential.helper', ''], ...(input.writes ? ON_THE_DISK : []), ...(credential ? loanConnection(credential.urls) : [])];
  return {
    env: {
      ...gitConfigEntries(input.configCount, entries),
      ...NO_PROMPT,
      ...(credential ? {
        // No transport but the loan's own: no remote helper (`remote.<name>.vcs`) or `ext::` address a configuration names runs.
        GIT_ALLOW_PROTOCOL: [...new Set(credential.urls.map((url) => new URL(url).protocol.slice(0, -1)))].join(':'),
        // Certificates are verified, whatever the environment says.
        GIT_SSL_NO_VERIFY: undefined,
        LC_ALL: 'C'
      } : {})
    },
    ...(credential ? { descriptor3: `username=${credential.username}\npassword=${credential.token}\n`, urls: credential.urls } : {})
  };
}

/**
 * How a command holding a loan's token reaches its host, whatever the repository's, the person's
 * or the system's Git configuration says: an agent on This computer runs as the person and can
 * write all three. These entries come from the environment, which Git reads last, so they win
 * over any entry for an equally specific address, and none is more specific than the address
 * itself.
 * - No program a configuration names runs while the pipe may still hold the token: no repository
 *   hook or file-system monitor (`UNATTENDED_GIT_ENV`), no command listing an alternate object
 *   store's refs, no push certificate signed, and no submodule, garbage collection or maintenance
 *   started. Git's documented keys that run a program during a fetch, push or listing are these,
 *   with the transports and helpers below.
 * - For each of the loan's addresses: certificates verified, no proxy but the one Task Monki's own
 *   environment names, and no host resolution but its own environment's, so no other server
 *   answers for the host. A certificate authority a configuration names cannot be cleared this
 *   way; without another server to present it, it reaches nothing.
 * - One credential helper, which hands over the pipe's credential only when Git asks for exactly
 *   one of the loan's addresses with no user name in it, so an address a configuration rewrites
 *   (`url.<base>.insteadOf`) gets nothing.
 */
function loanConnection(urls: readonly string[]): Array<[string, string]> {
  const resolve = ownConfigValues('http.curloptresolve');
  const addresses = urls.map((url) => `'${url.replace(/'/gu, `'\\''`)}'`).join('|');
  const helper = '!f() { test "$1" = get || exit 0; s=; h=; p=; u=; while IFS= read -r l && test -n "$l"; do case "$l" in ' +
    'protocol=*) s=${l#protocol=};; host=*) h=${l#host=};; path=*) p=${l#path=};; username=*) u=1;; esac; done; ' +
    `test -z "$u" || exit 0; case "$s://$h/$p" in ${addresses}) cat <&3;; esac; }; f`;
  return [
    ['core.hooksPath', os.devNull],
    ['core.fsmonitor', 'false'],
    // Empty is Git's own listing; a repository's alternates otherwise run the command it names.
    ['core.alternateRefsCommand', ''],
    ['push.gpgSign', 'false'],
    ['fetch.recurseSubmodules', 'false'],
    ['push.recurseSubmodules', 'no'],
    ['submodule.recurse', 'false'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['transfer.bundleURI', 'false'],
    ['credential.useHttpPath', 'true'],
    ['credential.helper', helper],
    ...urls.flatMap((url): Array<[string, string]> => {
      const proxy = ownProxy(new URL(url));
      return [
        [`http.${url}.sslVerify`, 'true'],
        [`http.${url}.proxy`, proxy],
        // A remote named by the address names a proxy that Git prefers to any `http.proxy`.
        [`remote.${url}.proxy`, proxy],
        // An empty entry clears every resolution read before it.
        [`http.${url}.curloptResolve`, ''],
        ...resolve.map((value): [string, string] => [`http.${url}.curloptResolve`, value])
      ];
    })
  ];
}

/** The proxy Git would take from Task Monki's own environment for an address, or none (an empty value): never for one of this machine. */
function ownProxy({ protocol, hostname }: URL): string {
  if (hostname === '127.0.0.1') return '';
  const env = process.env;
  const named = protocol === 'https:' ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy;
  return named || env.all_proxy || env.ALL_PROXY || '';
}

/** The values Task Monki's own environment gives a Git configuration `key` (lowercase), which no file holds. */
function ownConfigValues(key: string): string[] {
  const count = Number(process.env.GIT_CONFIG_COUNT ?? '0');
  return Array.from({ length: Number.isInteger(count) && count > 0 ? count : 0 }, (_, index) => index)
    .filter((index) => process.env[`GIT_CONFIG_KEY_${index}`]?.toLowerCase() === key)
    .map((index) => process.env[`GIT_CONFIG_VALUE_${index}`] ?? '');
}

/** The variables that add `entries` after the `count` configuration entries already set in Git's environment. */
function gitConfigEntries(count: string | undefined, entries: ReadonlyArray<[string, string]>): Record<string, string> {
  const start = Number(count ?? '0');
  if (!Number.isInteger(start) || start < 0) throw new Error('GIT_CONFIG_COUNT is not a count.');
  const next: Record<string, string> = { GIT_CONFIG_COUNT: String(start + entries.length) };
  entries.forEach(([key, value], index) => {
    next[`GIT_CONFIG_KEY_${start + index}`] = key;
    next[`GIT_CONFIG_VALUE_${start + index}`] = value;
  });
  return next;
}

/**
 * What gh and glab take as their token in an agent's environment: no token at all. Both read it
 * before the system's keychain, which they otherwise ask even when their folder names no account.
 * glab gets it by its second name (https://docs.gitlab.com/cli/authentication): by the first,
 * `GITLAB_TOKEN`, an agent such as OpenCode finds a GitLab account and offers models that cannot run.
 */
const NO_CLI_SIGN_IN = 'no-git-host-sign-in-for-agents';

/** The empty folder gh and glab read in agents' environments on this host, or none. */
let agentGitHostFolder: string | undefined;

/**
 * Makes `folder` the one gh and glab read in every agent's environment on this host: made again,
 * empty, at each start, so no sign-in an agent left there reaches the next, and not writable, so
 * none is left while the host runs. Without a folder, gh and glab read their usual ones.
 */
export async function configureAgentGitHostFolder(folder: string | undefined): Promise<void> {
  agentGitHostFolder = undefined;
  if (!folder) return;
  // Opened for its removal only when it is the folder itself, never what a link there names.
  if ((await fs.lstat(folder).catch(() => undefined))?.isDirectory()) await fs.chmod(folder, 0o700);
  await fs.rm(folder, { recursive: true, force: true });
  await fs.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
  // Fails when anything is there again, such as a link made since the removal: none is followed.
  await fs.mkdir(folder, { mode: 0o500 });
  agentGitHostFolder = folder;
}

/**
 * What an agent's Git, ssh, gh and glab run with, so the person's Git host credentials never
 * reach them, after the `configCount` configuration entries its environment carries and before
 * `entries`: every credential helper the system, the user or a repository names cleared, and
 * every extra HTTP header named for all addresses; no prompt; ssh with no configuration, key or
 * agent of the person's, never asking; and gh and glab reading the host's empty folder
 * (`configureAgentGitHostFolder`) and a token no host takes (`NO_CLI_SIGN_IN`).
 */
export function agentGitEnvironment(
  configCount: string | undefined,
  entries: ReadonlyArray<[string, string]> = []
): Record<string, string> {
  const folder = agentGitHostFolder;
  return {
    ...gitConfigEntries(configCount, [['credential.helper', ''], ['http.extraHeader', ''], ...entries]),
    ...NO_PROMPT,
    GIT_SSH_COMMAND: 'ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o BatchMode=yes',
    GH_TOKEN: NO_CLI_SIGN_IN,
    GH_ENTERPRISE_TOKEN: NO_CLI_SIGN_IN,
    GITLAB_ACCESS_TOKEN: NO_CLI_SIGN_IN,
    ...(folder ? { GH_CONFIG_DIR: folder, GLAB_CONFIG_DIR: folder } : {})
  };
}

/**
 * An agent process's environment, on every runtime and host: `env` with `agentGitEnvironment`.
 * Tokens gh would take from an environment and the person's ssh agent never reach it: a
 * provider's environment is an allowlist (`sanitizeEnvironment`).
 */
export function agentProcessEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, ...agentGitEnvironment(env.GIT_CONFIG_COUNT) };
}
