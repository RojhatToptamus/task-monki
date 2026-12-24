import fs from 'node:fs/promises';
import type { ConnectionKeyErrorCode } from '../shared/host/desktopHost';

/** The parts of Electron's `safeStorage` the vault uses. */
export interface ConnectionKeyEncryption {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Linux only: which store `safeStorage` uses; `basic_text` is no keychain at all. */
  getSelectedStorageBackend?(): string;
}

export interface ConnectionKeyVaultOptions {
  /** Where the keys are kept, as `safeStorage` ciphertext with their last four characters (0600). */
  file: string;
  encryption: ConnectionKeyEncryption;
  platform?: NodeJS.Platform;
}

/** A key read or kept refused, in fixed words: no error carries a key or any part of it. */
export class ConnectionKeyError extends Error {
  override readonly name = 'ConnectionKeyError';

  constructor(readonly code: ConnectionKeyErrorCode) {
    super(CONNECTION_KEY_ERROR_WORDS[code]);
  }
}

const CONNECTION_KEY_ERROR_WORDS: Record<ConnectionKeyErrorCode, string> = {
  NO_KEY: 'No key is kept for this connection.',
  KEYCHAIN_UNAVAILABLE: 'This computer has no keychain to keep the key in.',
  UNREADABLE: 'The kept key could not be read. Add it again.',
  INVALID: 'That is not a key. Paste the whole key.'
};

const CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/u;
const KEY_MIN = 8;
const KEY_MAX = 4096;
/** A key is one printable token: no spaces, line breaks or control characters. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/u;

interface StoredKey {
  ciphertext: string;
  lastFour: string;
}

/**
 * Connections' keys, held in Electron main: `safeStorage` ciphertext in
 * a file of their own, each with its last four characters for the page. Refused where `safeStorage`
 * has no OS keychain (Linux's `basic_text`). The host borrows a key for one launch by a typed message
 * of its own; the renderer adds one only through the desktop's own bridge.
 */
export class ConnectionKeyVault {
  private keys = new Map<string, StoredKey>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly options: ConnectionKeyVaultOptions) {}

  /** Reads the keys kept from an earlier start; a file that cannot be read keeps none. */
  async load(): Promise<void> {
    const stored = await fs.readFile(this.options.file, 'utf8').then((text) => {
      try {
        return JSON.parse(text) as { keys?: unknown } | null;
      } catch {
        return undefined;
      }
    }, () => undefined);
    const keys = new Map<string, StoredKey>();
    const entries = stored && typeof stored.keys === 'object' && stored.keys !== null ? Object.entries(stored.keys) : [];
    for (const [connectionId, value] of entries) {
      if (!CONNECTION_ID.test(connectionId) || !value || typeof value !== 'object') continue;
      const { ciphertext, lastFour } = value as Record<string, unknown>;
      if (typeof ciphertext === 'string' && typeof lastFour === 'string' && lastFour.length <= 4) keys.set(connectionId, { ciphertext, lastFour });
    }
    this.keys = keys;
  }

  /** Whether keys can be kept here: `safeStorage` works, and on an OS keychain. */
  available(): boolean {
    return keychainAvailable(this.options.encryption, this.options.platform);
  }

  /** Keeps a pasted key for a connection, replacing any it had; answers its last four characters. */
  async save(connectionId: unknown, key: unknown): Promise<{ lastFour: string }> {
    const id = requireConnectionId(connectionId);
    if (typeof key !== 'string') throw new ConnectionKeyError('INVALID');
    const trimmed = key.trim();
    if (trimmed.length < KEY_MIN || trimmed.length > KEY_MAX || !KEY_CHARACTERS.test(trimmed)) throw new ConnectionKeyError('INVALID');
    if (!this.available()) throw new ConnectionKeyError('KEYCHAIN_UNAVAILABLE');
    let ciphertext: string;
    try {
      ciphertext = this.options.encryption.encryptString(trimmed).toString('base64');
    } catch {
      throw new ConnectionKeyError('KEYCHAIN_UNAVAILABLE');
    }
    const lastFour = trimmed.slice(-4);
    this.keys.set(id, { ciphertext, lastFour });
    await this.save_();
    return { lastFour };
  }

  /** A connection's key, for one launch of its process. */
  read(connectionId: unknown): string {
    const stored = this.keys.get(requireConnectionId(connectionId));
    if (!stored) throw new ConnectionKeyError('NO_KEY');
    if (!this.available()) throw new ConnectionKeyError('KEYCHAIN_UNAVAILABLE');
    try {
      const key = this.options.encryption.decryptString(Buffer.from(stored.ciphertext, 'base64'));
      if (!key) throw new Error('empty');
      return key;
    } catch {
      throw new ConnectionKeyError('UNREADABLE');
    }
  }

  /** A kept key's last four characters, or undefined where none is kept. */
  lastFour(connectionId: unknown): string | undefined {
    return this.keys.get(requireConnectionId(connectionId))?.lastFour;
  }

  /** Deletes a connection's key and its last four characters, as Disconnect and Forget do. */
  async delete(connectionId: unknown): Promise<void> {
    if (!this.keys.delete(requireConnectionId(connectionId))) return;
    await this.save_();
  }

  /** Writes the keys as they are when the write runs, one write at a time, each whole before it replaces the file. */
  private save_(): Promise<void> {
    const write = this.saving.then(() => this.write(), () => this.write());
    this.saving = write.catch(() => undefined);
    return write;
  }

  private async write(): Promise<void> {
    await writePrivateJson(this.options.file, { keys: Object.fromEntries([...this.keys].map(([id, value]) => [id, { ...value }])) });
  }
}

/** Whether `safeStorage` keeps secrets in an OS keychain here: Linux's `basic_text` is none. */
export function keychainAvailable(encryption: ConnectionKeyEncryption, platform: NodeJS.Platform = process.platform): boolean {
  if (!encryption.isEncryptionAvailable()) return false;
  if (platform !== 'linux') return true;
  try {
    return encryption.getSelectedStorageBackend?.() !== 'basic_text';
  } catch {
    return false;
  }
}

/** Writes `value` whole, owner-only (0600), before it replaces `file`. */
export async function writePrivateJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await fs.chmod(temporary, 0o600);
  await fs.rename(temporary, file);
}

function requireConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !CONNECTION_ID.test(value)) throw new ConnectionKeyError('INVALID');
  return value;
}
