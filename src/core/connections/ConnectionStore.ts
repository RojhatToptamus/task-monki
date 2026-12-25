import type { ConnectionErrorCode, ConnectionKind, ConnectionState } from '../../shared/connections';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * A connection as SQLite keeps it (migrations 20 and 21): its identity, its state and what the runtime
 * reported at sign-in. Never a secret, a key or the account's name. `connecting` is never stored: a
 * sign-in in progress belongs to the process that runs it.
 */
export interface StoredConnection {
  id: string;
  kind: ConnectionKind;
  runtimeId: string;
  state: Exclude<ConnectionState, 'connecting'>;
  /** The account the runtime reported at sign-in, opaque. */
  accountHash?: string;
  /** Its plan, such as "Plus" or "Max", when the runtime said. */
  planLabel?: string;
  /** Why it is in `error`; present exactly then. */
  errorCode?: ConnectionErrorCode;
  recordRevision: number;
  createdAt: string;
  updatedAt: string;
}

export type ConnectionPatch = Partial<Pick<StoredConnection, 'state' | 'accountHash' | 'planLabel' | 'errorCode'>>;

export interface ConnectionStore {
  list(): Promise<StoredConnection[]>;
  get(id: string): Promise<StoredConnection | undefined>;
  /** Adds a connection; an existing id is kept as it is and returned. */
  create(record: Omit<StoredConnection, 'recordRevision' | 'createdAt' | 'updatedAt'>): Promise<StoredConnection>;
  /** Changes a connection at the revision it was read at; a key set to undefined is cleared. */
  update(id: string, expectedRevision: number, patch: ConnectionPatch): Promise<StoredConnection>;
  delete(id: string): Promise<void>;
  /** The active source of each provider that has one. */
  activeSources(): Promise<Record<string, string>>;
  setActiveSource(runtimeId: string, connectionId: string): Promise<void>;
}

/** Refuses a record whose fields disagree with each other, as the table's checks do. */
export function assertConnectionRecord(record: StoredConnection): void {
  if ((record.state === 'error') !== (record.errorCode !== undefined)) {
    throw new Error('A connection has an error code exactly when it is in error.');
  }
}

/** A connection store in memory, for hosts and tests without a profile. */
export class MemoryConnectionStore implements ConnectionStore {
  private readonly records = new Map<string, StoredConnection>();
  private readonly active = new Map<string, string>();

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  async list(): Promise<StoredConnection[]> {
    return [...this.records.values()].map((record) => structuredClone(record));
  }

  async activeSources(): Promise<Record<string, string>> {
    return Object.fromEntries(this.active);
  }

  async setActiveSource(runtimeId: string, connectionId: string): Promise<void> {
    this.active.set(runtimeId, connectionId);
  }

  async get(id: string): Promise<StoredConnection | undefined> {
    const record = this.records.get(id);
    return record ? structuredClone(record) : undefined;
  }

  async create(input: Omit<StoredConnection, 'recordRevision' | 'createdAt' | 'updatedAt'>): Promise<StoredConnection> {
    const existing = this.records.get(input.id);
    if (existing) return structuredClone(existing);
    const now = this.now();
    const record: StoredConnection = { ...structuredClone(input), recordRevision: 0, createdAt: now, updatedAt: now };
    assertConnectionRecord(record);
    this.records.set(record.id, record);
    return structuredClone(record);
  }

  async update(id: string, expectedRevision: number, patch: ConnectionPatch): Promise<StoredConnection> {
    const current = this.records.get(id);
    if (!current) throw new UserFacingError('That connection no longer exists.');
    if (current.recordRevision !== expectedRevision) throw new Error('The connection changed before it could be updated.');
    const next = applyConnectionPatch(current, patch, this.now());
    this.records.set(id, next);
    return structuredClone(next);
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }
}

export function applyConnectionPatch(current: StoredConnection, patch: ConnectionPatch, now: string): StoredConnection {
  const next: StoredConnection = { ...current, recordRevision: current.recordRevision + 1, updatedAt: now };
  for (const [key, value] of Object.entries(patch) as Array<[keyof ConnectionPatch, unknown]>) {
    if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
    else (next as unknown as Record<string, unknown>)[key] = value;
  }
  assertConnectionRecord(next);
  return next;
}
