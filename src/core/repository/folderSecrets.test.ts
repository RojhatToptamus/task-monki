import { describe, expect, it } from 'vitest';
import { holdsSecret, looksSecret, secretName } from './folderSecrets';

describe('what stays out of a first commit', () => {
  it('knows a secret by its name in every case and folder', () => {
    for (const file of ['.env', '.ENV.Local', 'prod.env', 'a/b/.envrc', 'cert/Server.PEM', 'id_rsa.pub', '.ssh/config', 'a/.aws/config', 'secrets.yaml', 'x.tfstate.backup', '．env']) expect(secretName(file), file).toBeDefined();
    for (const file of ['src/environment.ts', 'env.ts', 'docs/keys.md', 'monkey.ts', 'src/secretary.ts', 'keyboard.key.ts', 'package.json']) expect(secretName(file), file).toBeUndefined();
  });

  it('asks about what only looks like a password, and not about code that speaks of one', () => {
    for (const words of ['DB_PASSWORD=hunter2hunter2', '"api_key": "9f8c2ad14be7430d91aa"', 'redis://app:s3cr3tpw@cache.shop.dev']) expect(looksSecret(words), words).toBe(true);
    for (const words of ['password: string', 'token = await readToken(id)', 'const secret = config.auth.secret2', 'API_KEY=your-api-key-123456', 'postgres://postgres:postgres@localhost', 'accessToken: process.env.TOKEN_12345678', 'https://example.com/a:b@c']) expect(looksSecret(words), words).toBe(false);
    expect(holdsSecret('The docs say that a key begins with ghp_ or sk-ant-.')).toBe(false);
  });
});
