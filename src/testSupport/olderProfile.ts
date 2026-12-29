import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * Puts the database that Task Monki 0.8.0 saved into a new profile: tasks with turns, one with waiting messages, a
 * file and unsent words, a chat without a task and a Design. The files beside it are missing, as after a bad copy.
 */
export async function olderProfile(profileRoot: string): Promise<string> {
  const databasePath = path.join(profileRoot, 'storage', 'task-monki.sqlite3');
  await fs.mkdir(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  const saved = await fs.readFile(path.join(process.cwd(), 'src/testSupport/fixtures/profile-0.8.0.sqlite3.gz'));
  await fs.writeFile(databasePath, gunzipSync(saved), { mode: 0o600 });
  return databasePath;
}
