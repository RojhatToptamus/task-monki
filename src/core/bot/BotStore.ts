import {
  BOT_LIMITS, noteSort,
  type Bot, type BotGoal, type BotLead, type BotLogEntry, type BotNote, type BotPermission, type BotPromise, type BotQuestion, type BotRule, type BotSaid,
  type ShortKind, type ShortRef
} from '../../shared/bot';
import {
  botShape, goalShape, leadShape, logShape, noteShape, permissionShape, promiseShape, questionShape, ruleShape, saidShape
} from '../../shared/botShapes';
import type { Shape } from '../../shared/shape';
import { UserFacingError } from '../../shared/userFacingError';
import type { AppDatabase, SqlReader, SqlValue } from '../storage/sqlite/AppDatabase';

interface Records {
  bots: Bot;
  notes: BotNote;
  rules: BotRule;
  goals: BotGoal;
  leads: BotLead;
  permissions: BotPermission;
  questions: BotQuestion;
  promises: BotPromise;
  said: BotSaid;
}
export type BotRecordKind = keyof Records;

type Row = Record<string, SqlValue>;
type Where = Record<string, SqlValue>;

interface Table<T> {
  name: string;
  /** The column of its key, and its place in the record. */
  key: readonly [column: string, field: keyof T & string];
  shape: Shape<T>;
  /** What the database knows of a record beside its payload. */
  columns(record: T): Record<string, SqlValue>;
  order: string;
  /** Columns that the database empties when what they name is deleted. The record keeps the id, so it still says what was there. */
  outlives?: Record<string, string>;
  /** How many a record of this sort can stand beside, and what a person reads when no more fit. */
  limit?(record: T): { where: Where; most: number; words: string } | undefined;
}

const times = (record: { createdAt: string; updatedAt: string }) => ({ created_at: record.createdAt, updated_at: record.updatedAt });

const TABLES: { readonly [K in BotRecordKind]: Table<Records[K]> } = {
  bots: {
    name: 'bots', key: ['id', 'id'], shape: botShape, order: 'is_main DESC, created_at, id',
    columns: (bot) => ({ is_main: bot.main ? 1 : 0, task_id: bot.taskId, ...times(bot) }),
    limit: () => ({ where: {}, most: BOT_LIMITS.bots, words: `You can have ${BOT_LIMITS.bots} bots` })
  },
  notes: {
    name: 'bot_notes', key: ['id', 'id'], shape: noteShape, order: 'created_at, id',
    columns: (note) => ({ scope: note.scope, repository_id: note.repositoryId ?? null, state: note.state, ...times(note) }),
    limit: (note) => note.state === 'ACTIVE' ? {
      where: { state: 'ACTIVE', scope: note.scope, repository_id: note.repositoryId ?? null },
      most: note.scope === 'PERSON' ? BOT_LIMITS.notesAboutPerson : BOT_LIMITS.notesOfProject, words: 'There are too many notes. Replace or forget one'
    } : undefined
  },
  rules: {
    name: 'bot_rules', key: ['id', 'id'], shape: ruleShape, order: 'created_at, id',
    columns: (rule) => ({ bot_id: rule.botId ?? null, state: rule.state, ...times(rule) }),
    limit: (rule) => rule.state === 'ACTIVE' ? { where: { state: 'ACTIVE' }, most: BOT_LIMITS.rules, words: `${BOT_LIMITS.rules} rules at most. Remove one` } : undefined
  },
  goals: {
    name: 'bot_goals', key: ['id', 'id'], shape: goalShape, order: 'created_at, id',
    columns: (goal) => ({ bot_id: goal.botId, state: goal.state, ...times(goal) }),
    limit: (goal) => goal.state === 'ACTIVE' ? { where: { bot_id: goal.botId, state: 'ACTIVE' }, most: BOT_LIMITS.goals, words: `${BOT_LIMITS.goals} goals at most. Pause or end one` } : undefined
  },
  leads: {
    name: 'bot_leads', key: ['task_id', 'taskId'], shape: leadShape, order: 'created_at, task_id',
    columns: (lead) => ({ bot_id: lead.botId, goal_id: lead.goalId ?? null, after_task_id: lead.afterTaskId ?? null, state: lead.state, ...times(lead) }),
    outlives: { goal_id: 'bot_goals', after_task_id: 'tasks' }
  },
  permissions: {
    name: 'bot_permissions', key: ['id', 'id'], shape: permissionShape, order: 'created_at, id',
    columns: ({ botId, state, askedAt, givenAt, endsAt, endedAt }) => ({ bot_id: botId, state, ends_at: endsAt ?? null, created_at: askedAt, updated_at: endedAt ?? givenAt ?? askedAt })
  },
  questions: {
    name: 'bot_questions', key: ['id', 'id'], shape: questionShape, order: 'created_at, id',
    columns: (question) => ({ bot_id: question.botId, task_id: question.taskId ?? null, state: question.state, ...times(question) }),
    limit: ({ botId, state }) => state === 'OPEN' ? { where: { bot_id: botId, state }, most: BOT_LIMITS.openQuestions, words: `${BOT_LIMITS.openQuestions} open questions at most` } : undefined
  },
  promises: {
    name: 'bot_promises', key: ['id', 'id'], shape: promiseShape, order: 'due_at, id',
    columns: (promise) => ({ bot_id: promise.botId, due_at: promise.dueAt, state: promise.state, ...times(promise) }),
    limit: ({ botId, state }) => state === 'OPEN' ? { where: { bot_id: botId, state }, most: BOT_LIMITS.openPromises, words: `${BOT_LIMITS.openPromises} open promises at most` } : undefined
  },
  said: {
    name: 'bot_said', key: ['id', 'id'], shape: saidShape, order: 'after_order, at, id',
    columns: (said) => ({ bot_id: said.botId, after_order: said.afterOrder, at: said.at })
  }
};

const LOG_PAGE = 100;
/** So many old answers a page of the chat reads at once. */
const SAID_PAGE = 40;

/** Writes the tables of the bots, alone. Every record is checked on its way in and out, and what is stored keeps the real ids. */
export class BotStore {
  /** Bots of which a record cannot be read. */
  private damaged = new Set<string>();

  constructor(private readonly database: AppDatabase) {}

  /**
   * Finds the records that cannot be read. They are a fault of their bot, which is off from now on, and keep nobody
   * from the rest of their work.
   */
  async load(): Promise<void> {
    this.damaged = await this.database.read((reader) => {
      const damaged = new Set<string>();
      for (const kind of Object.keys(TABLES) as BotRecordKind[]) {
        for (const row of rowsOf(reader, kind, {})) {
          if (!recordOf(kind, row)) damaged.add(String((kind === 'bots' ? row.id : row.bot_id) ?? ''));
        }
      }
      return damaged;
    });
  }

  isDamaged(botId: string): boolean {
    return this.damaged.has(botId);
  }

  /** All bots, the main one first. One of which a record cannot be read is off. */
  bots(): Promise<Bot[]> {
    return this.database.read((reader) => rowsOf(reader, 'bots', {}).map((row) => {
      const bot = recordOf('bots', row) ?? withoutPayload(row);
      return this.damaged.has(bot.id) ? { ...bot, state: 'OFF' as const } : bot;
    }));
  }

  /** The records with these columns, in their order. One that cannot be read is left out, so a right in it does not count. */
  list<K extends Exclude<BotRecordKind, 'bots'>>(kind: K, where: Where = {}): Promise<Array<Records[K]>> {
    return this.database.read((reader) => rowsOf(reader, kind, where).flatMap((row) => recordOf(kind, row) ?? []));
  }

  async get<K extends Exclude<BotRecordKind, 'bots'>>(kind: K, id: string): Promise<Records[K] | undefined> {
    return (await this.list(kind, { [TABLES[kind].key[0]]: id }))[0];
  }

  /** Stores a new record or a changed one. A new one beyond the limit of its kind is refused. */
  async save<K extends BotRecordKind>(kind: K, record: Records[K]): Promise<void> {
    const table = TABLES[kind];
    const checked = table.shape(record, kind);
    await this.database.write((transaction) => {
      refuseBeyondLimit(transaction, kind, checked);
      const values: Row = { [table.key[0]]: checked[table.key[1]] as string, ...table.columns(checked), payload_json: JSON.stringify(checked) };
      for (const [column, target] of Object.entries(table.outlives ?? {})) {
        if (values[column] !== null && !transaction.get(`SELECT id FROM ${target} WHERE id = ?`, [values[column]!])) values[column] = null;
      }
      const columns = Object.keys(values);
      const changed = columns.filter((column) => column !== table.key[0]).map((column) => `${column} = excluded.${column}`);
      if (kind === 'bots') changed.push('record_revision = record_revision + 1');
      transaction.run(
        `INSERT INTO ${table.name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
         ON CONFLICT(${table.key[0]}) DO UPDATE SET ${changed.join(', ')}`,
        Object.values(values)
      );
    });
  }

  /** Changes the record of a bot as it stands at that moment, so two changes at once both count. */
  change(botId: string, change: (bot: Bot) => Bot): Promise<Bot> {
    return this.database.write(async (transaction) => {
      const row = transaction.get<Row>('SELECT * FROM bots WHERE id = ?', [botId]);
      const bot = row && recordOf('bots', row);
      if (!bot) throw new UserFacingError('This bot is gone.');
      const changed = { ...change(bot), updatedAt: new Date().toISOString() };
      await this.save('bots', changed);
      return changed;
    });
  }

  /** The same for the lead of a task, where there is one. */
  changeLead(taskId: string, change: (lead: BotLead) => BotLead): Promise<void> {
    return this.database.write(async () => {
      const lead = await this.get('leads', taskId);
      if (lead) await this.save('leads', { ...change(lead), updatedAt: new Date().toISOString() });
    });
  }

  /** Ends every right of a bot and takes back its questions, as it is turned off. */
  async withdraw(botId: string, at: string): Promise<void> {
    for (const permission of await this.list('permissions', { bot_id: botId })) {
      if (permission.state === 'ASKED' || permission.state === 'GIVEN') await this.save('permissions', { ...permission, state: 'ENDED', endedAt: at, endedBecause: 'BOT_OFF' });
    }
    for (const question of await this.list('questions', { bot_id: botId, state: 'OPEN' })) await this.save('questions', { ...question, state: 'WITHDRAWN', updatedAt: at });
  }

  /** Deletes a bot and all that is its own. Notes and tasks are the person's and stay. */
  async remove(botId: string): Promise<void> {
    await this.database.write((transaction) => void transaction.run('DELETE FROM bots WHERE id = ?', [botId]));
    this.damaged.delete(botId);
  }

  /** Adds a row to what happened, and lets the oldest go. A turn has one row, which its next steps change. */
  async log(entry: Omit<BotLogEntry, 'seq'>): Promise<void> {
    const checked = logShape(entry, 'log');
    await this.database.write((transaction) => {
      if (checked.kind === 'TURN' && transaction.run("UPDATE bot_log SET payload_json = ? WHERE bot_id = ? AND kind = 'TURN' AND payload_json ->> 'runId' = ?",
        [JSON.stringify(checked), checked.botId, checked.runId ?? null]).changes) return;
      transaction.run('INSERT INTO bot_log (bot_id, task_id, repository_id, kind, payload_json, at) VALUES (?, ?, ?, ?, ?, ?)',
        [checked.botId, checked.taskId ?? null, checked.repositoryId ?? null, checked.kind, JSON.stringify(checked), checked.at]);
      const turn = checked.kind === 'TURN';
      const sort = `bot_id = ? AND kind ${turn ? '=' : '<>'} 'TURN'`;
      transaction.run(`DELETE FROM bot_log WHERE ${sort} AND seq <= (SELECT seq FROM bot_log WHERE ${sort} ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
        [checked.botId, checked.botId, turn ? BOT_LIMITS.logTurns : BOT_LIMITS.logRows]);
    });
  }

  /** A page of what happened, the newest first. */
  logPage(botId: string, before = Number.MAX_SAFE_INTEGER): Promise<BotLogEntry[]> {
    return this.database.read((reader) => reader
      .all<Row>('SELECT seq, payload_json FROM bot_log WHERE bot_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?', [botId, before, LOG_PAGE])
      .flatMap((row) => {
        const entry = checkedOrNothing(logShape, row);
        return entry ? [{ ...entry, seq: Number(row.seq) }] : [];
      }));
  }

  logEntry(seq: number): Promise<BotLogEntry | undefined> {
    return this.database.read((reader) => {
      const row = reader.get<Row>('SELECT seq, payload_json FROM bot_log WHERE seq = ?', [seq]);
      const entry = row && checkedOrNothing(logShape, row);
      return entry && { ...entry, seq };
    });
  }

  /** One row of what happened, with what the person made of it since. */
  changeLog(seq: number, change: (entry: BotLogEntry) => BotLogEntry): Promise<BotLogEntry | undefined> {
    return this.database.write((transaction) => {
      const row = transaction.get<Row>('SELECT seq, payload_json FROM bot_log WHERE seq = ?', [seq]);
      const entry = row && checkedOrNothing(logShape, row);
      if (!entry) return undefined;
      const next = change({ ...entry, seq });
      const { seq: _seq, ...kept } = next;
      transaction.run('UPDATE bot_log SET payload_json = ? WHERE seq = ?', [JSON.stringify(logShape(kept, 'log')), seq]);
      return next;
    });
  }

  /** All that happened to one led task, the oldest first. */
  logOfTask(botId: string, taskId: string): Promise<BotLogEntry[]> {
    return this.database.read((reader) => reader
      .all<Row>('SELECT seq, payload_json FROM bot_log WHERE bot_id = ? AND task_id = ? ORDER BY seq', [botId, taskId])
      .flatMap((row) => {
        const entry = checkedOrNothing(logShape, row);
        return entry ? [{ ...entry, seq: Number(row.seq) }] : [];
      }));
  }

  /** Words that no turn holds, in their order: the newest before the place `before`. */
  saidPage(botId: string, before = Number.MAX_SAFE_INTEGER): Promise<BotSaid[]> {
    return this.database.read((reader) => reader
      .all<Row>('SELECT payload_json FROM bot_said WHERE bot_id = ? AND after_order < ? ORDER BY after_order DESC, at DESC, id DESC LIMIT ?', [botId, before, SAID_PAGE])
      .flatMap((row) => checkedOrNothing(saidShape, row) ?? []).reverse());
  }

  /** The row of a turn. */
  turnEntry(botId: string, runId: string): Promise<BotLogEntry | undefined> {
    return this.database.read((reader) => {
      const row = reader.get<Row>("SELECT seq, payload_json FROM bot_log WHERE bot_id = ? AND kind = 'TURN' AND payload_json ->> 'runId' = ? ORDER BY seq DESC LIMIT 1", [botId, runId]);
      const entry = row && checkedOrNothing(logShape, row);
      return entry && { ...entry, seq: Number(row.seq) };
    });
  }

  /** The number that stands for a target in every text to and from this bot's model. It never stands for another one, also when the target is gone. */
  shortId(botId: string, kind: ShortKind, targetId: string, givenAt = new Date().toISOString()): Promise<ShortRef> {
    return this.database.write((transaction) => {
      const known = transaction.get<{ number: number; given_at: string }>('SELECT number, given_at FROM bot_refs WHERE bot_id = ? AND kind = ? AND target_id = ?', [botId, kind, targetId]);
      if (known) return { kind, number: Number(known.number), targetId, givenAt: known.given_at };
      const { number } = transaction.get<{ number: number }>('SELECT coalesce(max(number), 0) + 1 AS number FROM bot_refs WHERE bot_id = ? AND kind = ?', [botId, kind])!;
      transaction.run('INSERT INTO bot_refs (bot_id, kind, number, target_id, given_at) VALUES (?, ?, ?, ?, ?)', [botId, kind, number, targetId, givenAt]);
      return { kind, number: Number(number), targetId, givenAt };
    });
  }

  shortIds(botId: string): Promise<ShortRef[]> {
    return this.database.read((reader) => reader
      .all<{ kind: ShortKind; number: number; target_id: string; given_at: string }>('SELECT kind, number, target_id, given_at FROM bot_refs WHERE bot_id = ? ORDER BY kind, number', [botId])
      .map((row) => ({ kind: row.kind, number: Number(row.number), targetId: row.target_id, givenAt: row.given_at })));
  }
}

function rowsOf(reader: SqlReader, kind: BotRecordKind, where: Where): Row[] {
  const { name, order } = TABLES[kind];
  const columns = Object.keys(where);
  const condition = columns.map((column) => `${column} IS ?`).join(' AND ');
  return reader.all<Row>(`SELECT * FROM ${name}${condition && ` WHERE ${condition}`} ORDER BY ${order}`, Object.values(where));
}

function checkedOrNothing<T>(shape: Shape<T>, row: Row): T | undefined {
  try {
    return shape(JSON.parse(String(row.payload_json)), 'record');
  } catch {
    return undefined;
  }
}

/** The record of a row, or nothing where it is no such record or says something else than its columns. */
function recordOf<K extends BotRecordKind>(kind: K, row: Row): Records[K] | undefined {
  const table = TABLES[kind];
  const record = checkedOrNothing(table.shape, row);
  if (!record) return undefined;
  const says: Row = { [table.key[0]]: record[table.key[1]] as string, ...table.columns(record) };
  const agrees = Object.entries(says).every(([column, value]) =>
    (typeof row[column] === 'bigint' ? Number(row[column]) : row[column]) === value || (row[column] === null && table.outlives?.[column]));
  return agrees ? record : undefined;
}

/** What is left of a bot whose own record cannot be read, so that the page can say so. */
function withoutPayload(row: Row): Bot {
  const at = String(row.created_at);
  return {
    id: String(row.id), main: Number(row.is_main) === 1, taskId: String(row.task_id), name: 'Bot', character: 'none', state: 'OFF', always: [], access: 'ASK',
    leaves: 10, starts: 'READS', openAtMost: 0, reviews: true, tells: 'NOTHING', seen: { at, main: {} }, createdAt: at, updatedAt: at
  };
}

function refuseBeyondLimit<K extends BotRecordKind>(reader: SqlReader, kind: K, record: Records[K]): void {
  const table = TABLES[kind];
  const limit = table.limit?.(record);
  if (!limit) return;
  const beside = rowsOf(reader, kind, limit.where).filter((row) => row[table.key[0]] !== record[table.key[1]]);
  if (kind === 'notes') refuseNote(record as BotNote, beside.flatMap((row) => recordOf('notes', row) ?? []));
  if (beside.length >= limit.most) throw new UserFacingError(limit.words);
}

/** The same words are noted once, and what a bot noticed leaves room for what the person wants. */
function refuseNote(note: BotNote, beside: readonly BotNote[]): void {
  const compared = (text: string) => text.normalize('NFC').toLowerCase();
  if (beside.some(({ text }) => compared(text) === compared(note.text))) throw new UserFacingError('This is noted already');
  if (noteSort(note) === 'NOTICED' && beside.filter((other) => noteSort(other) === 'NOTICED').length >= BOT_LIMITS.noticedOfProject) {
    throw new UserFacingError('There are too many noticed facts. Replace or forget one');
  }
}
