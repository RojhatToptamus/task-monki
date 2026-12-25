import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/** The database that an OpenCode started in `cwd` with `environment` opens, found as OpenCode finds it. */
export function openCodeDatabasePath(environment: NodeJS.ProcessEnv, cwd: string): string {
  const home = (process.platform === 'win32' ? environment.USERPROFILE : environment.HOME) || os.homedir();
  return path.resolve(cwd, environment.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
}

/**
 * Whether OpenCode's data on this computer is still version 1's. Version 2 converts it as its server starts,
 * and nothing converts it back. Version 1 keeps its sessions in `session`; the first step of the conversion
 * makes `session_v2`. The database is only read. One that cannot be read counts as version 1's, so the
 * person is asked.
 */
export function holdsOpenCode1Data(environment: NodeJS.ProcessEnv, cwd: string): boolean {
  const file = openCodeDatabasePath(environment, cwd);
  if (!existsSync(file)) return false;
  // `immutable` makes no file beside the database, but reads past what still stands in its log.
  const logged = (statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0;
  const address = pathToFileURL(file);
  if (!logged) address.searchParams.set('immutable', '1');
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(address, { readOnly: true });
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session', 'session_v2')").all()
      .map((row) => row.name);
    return tables.includes('session') && !tables.includes('session_v2');
  } catch {
    return true;
  } finally {
    database?.close();
  }
}
