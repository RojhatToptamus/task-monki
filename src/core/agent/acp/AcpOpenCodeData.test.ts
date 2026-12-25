import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { holdsOpenCode1Data, openCodeDatabasePath } from './AcpOpenCodeData';

describe('OpenCode 1\'s data on this computer', () => {
  async function dataFolder() {
    const environment = { HOME: await testDirectory('task-monki-opencode-data-'), USERPROFILE: '' };
    environment.USERPROFILE = environment.HOME;
    const file = openCodeDatabasePath(environment, environment.HOME);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const write = (sql: string) => {
      const database = new DatabaseSync(file);
      database.exec(sql);
      return database;
    };
    return { environment, file, write, held: () => holdsOpenCode1Data(environment, environment.HOME) };
  }

  it('is found by its sessions until version 2 made its own, and is only read', async () => {
    const { file, write, held } = await dataFolder();
    expect(held()).toBe(false);
    write('CREATE TABLE session (id TEXT PRIMARY KEY)').close();
    const before = await fs.readFile(file);
    expect(held()).toBe(true);
    expect(await fs.readFile(file)).toEqual(before);
    expect(await fs.readdir(path.dirname(file))).toEqual(['opencode.db']);

    // A running or stopped server leaves its last changes in the log beside the database.
    const converting = write('PRAGMA journal_mode = WAL; CREATE TABLE session_v2 (id TEXT PRIMARY KEY)');
    try {
      expect((await fs.stat(`${file}-wal`)).size).toBeGreaterThan(0);
      expect(held()).toBe(false);
    } finally {
      converting.close();
    }
    expect(held()).toBe(false);
  });

  it('counts as there where the database cannot be read, so the person is asked', async () => {
    const { file, held } = await dataFolder();
    await fs.writeFile(file, 'not a database, or one that this version of SQLite does not know'.repeat(20));
    expect(held()).toBe(true);
  });

  it('is looked for where the started OpenCode opens it', () => {
    const home = path.resolve('/home/person');
    const environment = { HOME: home, USERPROFILE: home };
    expect(openCodeDatabasePath(environment, '/app')).toBe(path.join(home, '.local', 'share', 'opencode', 'opencode.db'));
    expect(openCodeDatabasePath({ ...environment, XDG_DATA_HOME: path.resolve('/data') }, '/app')).toBe(path.join(path.resolve('/data'), 'opencode', 'opencode.db'));
  });
});
