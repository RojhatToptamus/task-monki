import type { ServerSystem } from '../../shared/host/desktopHost';
import { isOlder } from '../../shared/version';

/**
 * What the app runs on a server, for any login shell: each reads one word in single quotes alike, and
 * `sh` reads the rest. All of Task Monki's program and data is in this folder of the account's home.
 */
const FOLDER = '$HOME/.task-monki/server';
/** The oldest glibc that Node runs on. */
const OLDEST_GLIBC = '2.28';
const SYSTEMS: Record<string, ServerSystem> = { 'Linux x86_64': 'linux-x64', 'Linux aarch64': 'linux-arm64' };

const SAY_SYSTEM = 'printf "\\n@@task-monki {\\"system\\":\\"%s\\",\\"glibc\\":\\"%s\\"}\\n" "$(uname -sm)" "$(getconf GNU_LIBC_VERSION 2>/dev/null)"';

function sh(script: string): string {
  return `exec sh -c '${script}'`;
}

/** The relay of this version, or what the server is where that version does not stand there. */
export function relayCommand(version: string, question = ''): string {
  const program = `${FOLDER}/${version}`;
  return sh(`if [ -x "${program}/node" ]; then exec "${program}/node" "${program}/app/dist-electron/host/server/relay.js" "${FOLDER}/data" ${question}; fi; ${SAY_SYSTEM}`);
}

/** What the server is, whatever stands there. */
export function systemCommand(): string {
  return sh(SAY_SYSTEM);
}

/**
 * Unpacks its input beside the other versions. The folder appears by one rename, whole or not at all, also
 * with two at once. It is on the disk before that, so a power cut leaves no file of it empty. What a server
 * that lost its power left of another try goes after an hour. `replaces`: the folder there is damaged, and goes.
 * A host that runs from it goes on: the same files stand at the same place.
 */
export function installCommand(version: string, replaces = false): string {
  return sh(`umask 077; d="${FOLDER}"; mkdir -p "$d" && find "$d" -maxdepth 1 -name ".new-*" -mmin +60 -exec rm -rf {} + ; t=$(mktemp -d "$d/.new-XXXXXX") && trap "rm -rf \\"$t\\" \\"$t.old\\"" EXIT HUP TERM && ` +
    `tar xzf - -C "$t" && sync -f "$t" && ${replaces ? `{ mv -T "$d/${version}" "$t.old" 2>/dev/null; ` : '{ '}mv -T "$t" "$d/${version}" 2>/dev/null || [ -x "$d/${version}/node" ]; } && sync -f "$d"`);
}

/** Deletes the program with its data. Worktrees stand beside its folder, and the folder around both goes only when it is empty. */
export function uninstallCommand(): string {
  return sh(`rm -rf "${FOLDER}" && { rmdir "$HOME/.task-monki" 2>/dev/null; true; }`);
}

/** The system of a server by what `relayCommand` said of it; undefined where the host does not run. */
export function serverSystem({ system, glibc }: Record<string, unknown>): ServerSystem | undefined {
  const version = /^glibc (\d+\.\d+)/u.exec(String(glibc))?.[1];
  return version && !isOlder(version, OLDEST_GLIBC) ? SYSTEMS[String(system)] : undefined;
}
