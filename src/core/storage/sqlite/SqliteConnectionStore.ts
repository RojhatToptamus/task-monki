import {
  applyConnectionPatch,
  assertConnectionRecord,
  type ConnectionPatch,
  type ConnectionStore,
  type StoredConnection
} from '../../connections/ConnectionStore';
import type { ConnectionErrorCode } from '../../../shared/connections';
import type { AppDatabase, SqlRowValue } from './AppDatabase';
import { UserFacingError } from '../../../shared/userFacingError';

interface ConnectionRow {
  [column: string]: SqlRowValue;
  id: string;
  kind: string;
  runtime_id: string;
  state: string;
  account_hash: string | null;
  plan_label: string | null;
  error_code: string | null;
  record_revision: number;
  created_at: string;
  updated_at: string;
}

const COLUMNS = 'id, kind, runtime_id, state, account_hash, plan_label, error_code, record_revision, created_at, updated_at';

/** `provider_connections`: one row per connection, with no secret. */
export class SqliteConnectionStore implements ConnectionStore {
  constructor(
    private readonly database: AppDatabase,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  list(): Promise<StoredConnection[]> {
    return this.database.read((reader) =>
      reader.all<ConnectionRow>(`SELECT ${COLUMNS} FROM provider_connections ORDER BY created_at, id`).map(fromRow));
  }

  activeSources(): Promise<Record<string, string>> {
    return this.database.read((reader) => Object.fromEntries(
      reader.all<{ runtime_id: string; connection_id: string }>(
        'SELECT runtime_id, connection_id FROM provider_active_sources ORDER BY runtime_id'
      ).map((row) => [row.runtime_id, row.connection_id])
    ));
  }

  async setActiveSource(runtimeId: string, connectionId: string): Promise<void> {
    await this.database.write((transaction) => {
      transaction.run(
        `INSERT INTO provider_active_sources (runtime_id, connection_id, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(runtime_id) DO UPDATE SET connection_id = excluded.connection_id, updated_at = excluded.updated_at`,
        [runtimeId, connectionId, this.now()]
      );
    });
  }

  get(id: string): Promise<StoredConnection | undefined> {
    return this.database.read((reader) => {
      const row = reader.get<ConnectionRow>(`SELECT ${COLUMNS} FROM provider_connections WHERE id = ?`, [id]);
      return row ? fromRow(row) : undefined;
    });
  }

  create(input: Omit<StoredConnection, 'recordRevision' | 'createdAt' | 'updatedAt'>): Promise<StoredConnection> {
    const now = this.now();
    const record: StoredConnection = { ...structuredClone(input), recordRevision: 0, createdAt: now, updatedAt: now };
    assertConnectionRecord(record);
    return this.database.write((transaction) => {
      transaction.run(
        `INSERT INTO provider_connections (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
        toValues(record)
      );
      const stored = transaction.get<ConnectionRow>(`SELECT ${COLUMNS} FROM provider_connections WHERE id = ?`, [record.id]);
      if (!stored) throw new Error('The connection could not be recorded.');
      return fromRow(stored);
    });
  }

  update(id: string, expectedRevision: number, patch: ConnectionPatch): Promise<StoredConnection> {
    return this.database.write((transaction) => {
      const row = transaction.get<ConnectionRow>(`SELECT ${COLUMNS} FROM provider_connections WHERE id = ?`, [id]);
      if (!row) throw new UserFacingError('That connection no longer exists.');
      const current = fromRow(row);
      if (current.recordRevision !== expectedRevision) throw new Error('The connection changed before it could be updated.');
      const next = applyConnectionPatch(current, patch, this.now());
      const result = transaction.run(
        `UPDATE provider_connections
         SET state = ?, account_hash = ?, plan_label = ?, error_code = ?, record_revision = ?, updated_at = ?
         WHERE id = ? AND record_revision = ?`,
        [next.state, next.accountHash ?? null, next.planLabel ?? null, next.errorCode ?? null, next.recordRevision, next.updatedAt, id, expectedRevision]
      );
      if (Number(result.changes) !== 1) throw new Error('The connection changed before it could be updated.');
      return next;
    });
  }

  async delete(id: string): Promise<void> {
    await this.database.write((transaction) => {
      transaction.run('DELETE FROM provider_connections WHERE id = ?', [id]);
    });
  }
}

function toValues(record: StoredConnection): Array<string | number | null> {
  return [
    record.id,
    record.kind,
    record.runtimeId,
    record.state,
    record.accountHash ?? null,
    record.planLabel ?? null,
    record.errorCode ?? null,
    record.recordRevision,
    record.createdAt,
    record.updatedAt
  ];
}

function fromRow(row: ConnectionRow): StoredConnection {
  const record: StoredConnection = {
    id: row.id,
    kind: row.kind,
    runtimeId: row.runtime_id,
    state: row.state as StoredConnection['state'],
    ...(row.account_hash !== null ? { accountHash: row.account_hash } : {}),
    ...(row.plan_label !== null ? { planLabel: row.plan_label } : {}),
    ...(row.error_code !== null ? { errorCode: row.error_code as ConnectionErrorCode } : {}),
    recordRevision: Number(row.record_revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  assertConnectionRecord(record);
  return record;
}
