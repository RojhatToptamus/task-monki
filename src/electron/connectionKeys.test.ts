import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionKeyError, ConnectionKeyVault, type ConnectionKeyEncryption } from './connectionKeys';

const KEY = 'sk-test-0123456789-WXYZ';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** Reversible stand-in for the system's encrypted storage: a stored key is never plain. */
const encryption: ConnectionKeyEncryption = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`sealed:${[...plain].reverse().join('')}`),
  decryptString: (sealed: Buffer) => {
    const text = sealed.toString();
    if (!text.startsWith('sealed:')) throw new Error('not sealed');
    return [...text.slice('sealed:'.length)].reverse().join('');
  }
};

async function vault(overrides: Partial<ConnectionKeyEncryption> = {}, platform: NodeJS.Platform = 'darwin') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-connection-keys-'));
  roots.push(root);
  const file = path.join(root, 'connection-keys.json');
  const open = () => new ConnectionKeyVault({ file, encryption: { ...encryption, ...overrides }, platform });
  return { file, open, keys: open() };
}

/** Whatever an error says, it names no key and no part of one beyond the page's last four. */
function carriesNoKey(error: unknown): void {
  const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
  expect(text).not.toContain(KEY);
  expect(text).not.toContain('0123456789');
}

describe('ConnectionKeyVault', () => {
  it('keeps a key only as ciphertext with its last four characters, and lends it after a restart', async () => {
    const { file, open, keys } = await vault();
    expect(keys.available()).toBe(true);
    expect(await keys.save('conn-openai', `  ${KEY}\n`)).toEqual({ lastFour: 'WXYZ' });
    const stored = await fs.readFile(file, 'utf8');
    expect(stored).not.toContain(KEY);
    expect(JSON.parse(stored)).toEqual({ keys: { 'conn-openai': { ciphertext: expect.any(String), lastFour: 'WXYZ' } } });
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);

    const restarted = open();
    await restarted.load();
    expect(restarted.read('conn-openai')).toBe(KEY);
    expect(restarted.lastFour('conn-openai')).toBe('WXYZ');
    expect(restarted.lastFour('conn-anthropic')).toBeUndefined();

    // Disconnect deletes the ciphertext and its last four characters.
    await restarted.delete('conn-openai');
    expect(restarted.lastFour('conn-openai')).toBeUndefined();
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ keys: {} });
    let missing: unknown;
    try {
      restarted.read('conn-openai');
    } catch (error) {
      missing = error;
    }
    expect(missing).toEqual(new ConnectionKeyError('NO_KEY'));
  });

  it('refuses keys where safeStorage has no OS keychain, Linux\'s basic_text', async () => {
    const linux = await vault({ getSelectedStorageBackend: () => 'basic_text' }, 'linux');
    expect(linux.keys.available()).toBe(false);
    const refused = await linux.keys.save('conn-openai', KEY).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConnectionKeyError);
    expect((refused as ConnectionKeyError).code).toBe('KEYCHAIN_UNAVAILABLE');
    carriesNoKey(refused);
    await expect(fs.stat(linux.file)).rejects.toThrow();

    expect((await vault({ getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux')).keys.available()).toBe(true);
    expect((await vault({ isEncryptionAvailable: () => false })).keys.available()).toBe(false);
  });

  it('says why in fixed words, never with the key', async () => {
    const { keys } = await vault();
    for (const value of ['short', `${KEY} with spaces`, 42]) {
      const refused = await keys.save('conn-openai', value).catch((error: unknown) => error);
      expect((refused as ConnectionKeyError).code).toBe('INVALID');
      carriesNoKey(refused);
    }
    const badId = await keys.save('../escape', KEY).catch((error: unknown) => error);
    expect((badId as ConnectionKeyError).code).toBe('INVALID');
    carriesNoKey(badId);

    // A key that no longer decrypts is unreadable, and its error holds none of it.
    await keys.save('conn-openai', KEY);
    const broken = new ConnectionKeyVault({ file: (keys as unknown as { options: { file: string } }).options.file, encryption: { ...encryption, decryptString: () => { throw new Error(`cannot decrypt ${KEY}`); } } });
    await broken.load();
    let unreadable: unknown;
    try {
      broken.read('conn-openai');
    } catch (error) {
      unreadable = error;
    }
    expect((unreadable as ConnectionKeyError).code).toBe('UNREADABLE');
    carriesNoKey(unreadable);
  });
});
