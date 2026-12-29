import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTestPersistence } from '../../../testSupport/persistenceFixture';
import { olderProfile } from '../../../testSupport/olderProfile';
import { testDirectory } from '../../../testSupport/testDirectory';
import { AppDatabase } from './AppDatabase';
import { cleanSchemaCopies, SCHEMA_STEPS, schemaCopyPath } from './schemaSteps';
import { DatabaseNoRoomError } from './SqliteErrors';

afterEach(() => vi.restoreAllMocks());

interface Contents { version: number; objects: Record<string, string>; rows: Record<string, unknown[]> }

/** Everything that a file holds: its number, the text of each object, and each row of each table. */
function contentsOf(databasePath: string): Contents {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const objects = database.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all() as Array<{ type: string; name: string; sql: string | null }>;
    return {
      version: Number(database.prepare('PRAGMA user_version').get()!.user_version),
      objects: Object.fromEntries(objects.map(({ type, name, sql }) => [`${type} ${name}`, sql ?? ''])),
      rows: Object.fromEntries(objects.filter(({ type }) => type === 'table').map(({ name }) => [name, database.prepare(`SELECT * FROM "${name}"`).all()]))
    };
  } finally {
    database.close();
  }
}

async function older() {
  const profile = path.join(await testDirectory('task-monki-schema-step-'), 'profile');
  const databasePath = await olderProfile(profile);
  const copies = path.join(profile, 'backups');
  return {
    profile, databasePath, copies,
    step: async () => (await AppDatabase.open(databasePath, { acquireLease: false, schemaCopyFolder: copies })).close(),
    copyNames: () => fs.readdir(copies).catch(() => [] as string[])
  };
}

describe('a database that 0.8.0 saved', () => {
  it('keeps every row and object as it was, and gets the shape of a new file', async () => {
    const { databasePath, step, copies, copyNames } = await older();
    const before = contentsOf(databasePath);
    expect(before.version).toBe(2);
    expect(before.rows.tasks).toHaveLength(6);
    await step();

    const after = contentsOf(databasePath);
    expect(after.version).toBe(3);
    expect(after.objects).toMatchObject(before.objects);
    expect(after.rows).toMatchObject(before.rows);
    const added = Object.keys(after.rows).filter((table) => !(table in before.rows));
    expect(added.map((table) => [table, after.rows[table]!.length])).toEqual(
      ['bot_goals', 'bot_leads', 'bot_log', 'bot_notes', 'bot_permissions', 'bot_promises', 'bot_questions', 'bot_refs', 'bot_rules', 'bot_said', 'bots', 'sqlite_sequence']
        .map((table) => [table, 0]));

    const newFile = path.join(await testDirectory('task-monki-new-file-'), 'new.sqlite3');
    await (await AppDatabase.open(newFile)).close();
    expect(after.objects).toEqual(contentsOf(newFile).objects);

    // What 0.8.0 can still open.
    const [copy, ...others] = await copyNames();
    expect(others).toEqual([]);
    expect(contentsOf(path.join(copies, copy!))).toEqual(before);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(copies, copy!))).mode & 0o777).toBe(0o600);
  });

  it('opens as a profile whose tasks, chats, unsent words and Design are there, although the files beside it are gone', async () => {
    const { profile } = await older();
    const persistence = await openTestPersistence(profile);
    await persistence.tasks.init();
    const { tasks, chatMessages, chats, runs } = await persistence.tasks.snapshot();
    expect(tasks.map(({ kind }) => kind).sort()).toEqual(['DESIGN', 'NORMAL', 'NORMAL', 'NORMAL', 'NORMAL', 'TALK']);
    expect(chatMessages.map(({ text }) => text)).toEqual(['Read this file.', 'And then the ünïcode one.']);
    expect(chats).toMatchObject([{ draft: 'Not sent yet', pinned: 1 }]);
    expect(runs).toHaveLength(3);
  });

  it('is schema 2 again after the power goes in the middle, and takes the step at the next start', async () => {
    const { databasePath, step } = await older();
    const before = contentsOf(databasePath);
    const whole = await fs.readFile(databasePath);

    // The disk as it is while the step writes: half of the new pages in the file, the old ones in the journal.
    const writing = new DatabaseSync(databasePath);
    writing.exec(`PRAGMA cache_size = 1; PRAGMA cache_spill = 1; BEGIN IMMEDIATE; ${SCHEMA_STEPS[0]!.sql}; PRAGMA user_version = 3`);
    const cut = [await fs.readFile(databasePath), await fs.readFile(`${databasePath}-journal`)] as const;
    writing.exec('ROLLBACK');
    writing.close();
    expect(cut[0].equals(whole)).toBe(false);
    await fs.writeFile(databasePath, cut[0]);
    await fs.writeFile(`${databasePath}-journal`, cut[1]);

    const opened = new DatabaseSync(databasePath);
    opened.prepare('SELECT count(*) FROM tasks').get();
    opened.close();
    expect(contentsOf(databasePath)).toEqual(before);
    await step();
    expect(contentsOf(databasePath)).toMatchObject({ version: 3, rows: before.rows });
  });

  it('stays as it is and says how much room it needs when the disk is full before or in the step', async () => {
    const { databasePath, step, copyNames } = await older();
    const before = await fs.readFile(databasePath);
    const refused = { name: 'DatabaseNoRoomError', kind: 'FULL', message: 'Task Monki needs 6 MB of free space to update its data.' };

    const statfs = vi.spyOn(fs, 'statfs').mockResolvedValue({ bavail: 100, bsize: 4_096 } as Awaited<ReturnType<typeof fs.statfs>>);
    await expect(step()).rejects.toMatchObject(refused);
    statfs.mockRestore();

    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('CREATE TABLE bots')) exec.call(this, 'PRAGMA max_page_count = 1');
      return exec.call(this, sql);
    });
    const inside = await step().catch((error: unknown) => error);
    expect(inside).toBeInstanceOf(DatabaseNoRoomError);
    expect(inside).toMatchObject(refused);
    vi.restoreAllMocks();

    expect((await fs.readFile(databasePath)).equals(before)).toBe(true);
    expect(await copyNames()).toEqual([]);
    await step();
    expect(contentsOf(databasePath).version).toBe(3);
  });

  it('takes no step where a page or a relation is damaged, and changes nothing', async () => {
    const page = await older();
    const bytes = await fs.readFile(page.databasePath);
    // The root page of a table: its header says what the page is.
    const probe = new DatabaseSync(page.databasePath, { readOnly: true });
    const root = Number(probe.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'chat_messages'").get()!.rootpage);
    probe.close();
    bytes.fill(0xff, (root - 1) * 4_096, (root - 1) * 4_096 + 512);
    await fs.writeFile(page.databasePath, bytes);

    const relation = await older();
    const writer = new DatabaseSync(relation.databasePath);
    writer.exec("PRAGMA foreign_keys = OFF; INSERT INTO board_repositories (board_id, repository_id, ordinal) VALUES ('no-board', 'no-repository', 0)");
    writer.close();

    for (const damaged of [page, relation]) {
      const before = await fs.readFile(damaged.databasePath);
      await expect(damaged.step()).rejects.toMatchObject({ kind: 'CORRUPT' });
      expect((await fs.readFile(damaged.databasePath)).equals(before)).toBe(true);
      expect(await damaged.copyNames()).toEqual([]);
    }
  });
});

describe('the copies from before a step', () => {
  it('leaves the newest for a month, and nothing else of the folder is touched', async () => {
    const folder = await testDirectory('task-monki-schema-copies-');
    const day = 24 * 60 * 60 * 1000;
    const newest = new Date('2027-01-10T08:00:00.000Z');
    const paths = [new Date(newest.getTime() - 3 * day), new Date(newest.getTime() - 1), newest].map((at) => schemaCopyPath(folder, 3, at));
    for (const file of paths) await fs.writeFile(file, 'copy');
    await fs.mkdir(path.join(folder, 'backup-2027'));

    await cleanSchemaCopies(folder, newest.getTime() + 29 * day);
    expect((await fs.readdir(folder)).sort()).toEqual(['backup-2027', path.basename(paths[2]!)].sort());
    await cleanSchemaCopies(folder, newest.getTime() + 31 * day);
    expect(await fs.readdir(folder)).toEqual(['backup-2027']);
  });
});
