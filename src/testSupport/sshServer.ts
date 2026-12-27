import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { afterThisRun } from './afterThisRun';

/** The system's SSH server program; undefined where a test cannot start one. */
export const SSHD = process.platform === 'win32' ? undefined
  : ['/usr/sbin/sshd', '/usr/bin/sshd'].find((candidate) => spawnSync(candidate, ['-?']).error === undefined);

/** A folder for the server's side of a test, which goes with the run. It is not in the system's temporary folder: a socket's path is at most 103 bytes long on macOS. */
export async function makeServerFolder(name: string): Promise<string> {
  const folder = await fs.realpath(await fs.mkdtemp(`/tmp/${name}-`));
  // The host in it writes until it sees that the folder is gone.
  afterThisRun('rm -rf "$0"; sleep 3; rm -rf "$0"', folder);
  return folder;
}

export interface SshServer {
  port: number;
  /** What a person's configuration says of this server, with this test's own key and list of known hosts. */
  config(name: string, ...more: string[]): string;
  /** Stops all of it, or lets it go on: a line that dies without a word. */
  signal(signal: 'SIGSTOP' | 'SIGCONT' | 'SIGKILL', connectionsOnly?: boolean): void;
  close(): void;
}

/**
 * An SSH server of the test's own, for this account, on this machine. Every key and file is in `root`;
 * nothing reads or writes the person's `~/.ssh`. `command` runs in place of what the client asks for,
 * which it finds in `SSH_ORIGINAL_COMMAND`.
 */
export async function startSshServer(root: string, command?: string): Promise<SshServer> {
  const file = (name: string) => path.join(root, name);
  await fs.mkdir(root, { recursive: true });
  for (const key of ['key', 'host_key']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', file(key)]);
  const free = net.createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const { port } = free.address() as net.AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  await fs.writeFile(file('known'), `[127.0.0.1]:${port} ${(await fs.readFile(file('host_key.pub'), 'utf8')).split(' ').slice(0, 2).join(' ')}\n`);
  await fs.writeFile(file('sshd_config'), [
    'ListenAddress 127.0.0.1', `Port ${port}`, `HostKey ${file('host_key')}`, `AuthorizedKeysFile ${file('key.pub')}`,
    'PidFile none', 'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', ...(command ? [`ForceCommand ${command}`] : []), ''
  ].join('\n'));
  const server = spawn(SSHD!, ['-D', '-e', '-f', file('sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
  // The number can be another program's by then, so its command must still name this server's file.
  afterThisRun('ps -o command= -p "$0" | grep -qF "$1" && kill -9 "$0"', String(server.pid), file('sshd_config'));
  for await (const line of readline.createInterface({ input: server.stderr })) if (line.includes('listening on')) break;
  server.stderr.resume();
  const children = (pid: number): number[] => (spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.match(/\d+/gu) ?? []).map(Number)
    .filter((child) => spawnSync('ps', ['-o', 'comm=', '-p', String(child)], { encoding: 'utf8' }).stdout.includes('sshd')).flatMap((child) => [child, ...children(child)]);
  return {
    port,
    config: (name, ...more) => [
      `Host ${name}`, 'HostName 127.0.0.1', `Port ${port}`, `IdentityFile ${file('key')}`, 'IdentitiesOnly yes', 'IdentityAgent none',
      ...more, `UserKnownHostsFile ${file('known')}`, ''
    ].join('\n  '),
    signal(signal, connectionsOnly = false) {
      if (!connectionsOnly) process.kill(server.pid!, signal);
      for (const pid of children(server.pid!)) {
        try {
          process.kill(pid, signal);
        } catch (error) {
          // A connection that was over ended by itself since it was listed.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    },
    close: () => void server.kill('SIGKILL')
  };
}
