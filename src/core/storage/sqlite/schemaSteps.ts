import fs from 'node:fs/promises';
import path from 'node:path';
import { BOT_TABLES_SQL } from './botTables';

/** What brings a database from one schema to the next. It only adds tables and indexes, so no stored row changes. */
export interface SchemaStep {
  readonly from: number;
  readonly to: number;
  readonly sql: string;
}

export const SCHEMA_STEPS: readonly SchemaStep[] = [{ from: 2, to: 3, sql: BOT_TABLES_SQL }];

/** The steps that lead from one schema to another, in order; none where no way leads there. */
export function schemaStepsBetween(version: number, target: number): readonly SchemaStep[] {
  const steps: SchemaStep[] = [];
  for (let at = version; at !== target;) {
    const step = SCHEMA_STEPS.find((candidate) => candidate.from === at);
    if (!step) return [];
    steps.push(step);
    at = step.to;
  }
  return steps;
}

/**
 * The whole database as it was before a step, beside the backups. The version that saved it can still open it, so
 * the newest one stays for a month.
 */
const COPY_NAME = /^before-\d+-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.sqlite3(?:-journal)?$/u;
const COPY_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export function schemaCopyPath(folder: string, target: number, now = new Date()): string {
  return path.join(folder, `before-${target}-${now.toISOString().replace(/[:.]/gu, '-')}.sqlite3`);
}

/** Removes every copy but the newest, and that one too after a month. */
export async function cleanSchemaCopies(folder: string, now = Date.now()): Promise<void> {
  const names = await fs.readdir(folder).catch(() => []);
  const copies = names.flatMap((name) => {
    const time = COPY_NAME.exec(name)?.[1];
    return time ? [{ name, time, at: Date.parse(time.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/u, 'T$1:$2:$3.$4Z')) }] : [];
  });
  const newest = copies.map(({ time }) => time).sort().at(-1);
  for (const { name, time, at } of copies) {
    if (time === newest && now - at < COPY_KEPT_MS) continue;
    await fs.rm(path.join(folder, name), { force: true });
  }
}

/** Room for the copy, and for the journal and the pages of the step itself. */
const STEP_BYTES = 4 * 1024 * 1024;

/** How many bytes a step needs beside the database, and whether its disk has them. */
export async function roomForSchemaStep(databasePath: string): Promise<{ needed: number; enough: boolean }> {
  const [{ size }, disk] = await Promise.all([fs.stat(databasePath), fs.statfs(path.dirname(databasePath))]);
  const needed = size + STEP_BYTES;
  return { needed, enough: disk.bavail * disk.bsize >= needed };
}
