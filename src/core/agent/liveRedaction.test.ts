import { describe, expect, it } from 'vitest';
import { LiveRedaction } from './liveRedaction';

/** The text shown when `text` comes in parts of `size` characters, with a line end after it. */
function shown(text: string, size: number, sensitive: readonly string[] = []): string {
  const redaction = new LiveRedaction(() => sensitive);
  let out = '';
  for (let at = 0; at < text.length; at += size) out += redaction.add(text.slice(at, at + size));
  return out + redaction.add('\n');
}

describe('a text redacted as it comes', () => {
  it('shows prose and code as they are, however they are cut', () => {
    const text = 'The total is rounded once.\n\n- `src/cart.ts` keeps the cents, ä and 語 too\n```ts\nreturn round(total);\n```\nBasic setup is done.';
    for (const size of [1, 3, 7, 40, 1_000]) expect(shown(text, size)).toBe(`${text}\n`);
  });

  it('never shows a credential, wherever a part ends in it', () => {
    const key = `-----BEGIN PRIVATE KEY-----\n${`${'QUJD'.repeat(16)}\n`.repeat(3)}-----END PRIVATE KEY-----`;
    const text = `OPENAI_API_KEY=opaque-value-9 is set\nAuthorization: Bearer abc123DEF456ghi789\nuse sk-ant-abcdefghijklmnop now\npassword = "correct horse battery" here\n{"cookie": "id=one; two three"}\nmine is my own secret words\n${key}\nend`;
    for (const size of [1, 2, 5, 11, 64]) {
      const out = shown(text, size, ['my own secret words']);
      for (const secret of ['opaque-value', 'abc123DEF', 'sk-ant-abc', 'correct horse', 'horse battery', 'two three', 'own secret', 'QUJDQUJD']) expect(out).not.toContain(secret);
      expect(out).toContain('is set\n');
      expect(out.endsWith('end\n')).toBe(true);
    }
  });

  it('does as much for each part of a long line as for the first', () => {
    const redaction = new LiveRedaction(() => []);
    let out = '';
    for (let word = 0; word < 20_000; word += 1) out += redaction.add(`word${word} `);
    expect(out).toBe(Array.from({ length: 20_000 }, (_, word) => `word${word} `).join(''));
    expect((redaction as unknown as { line: string }).line.length).toBeLessThan(2_000);
  });

  it('holds back only so much, and goes on after it', () => {
    expect(shown(`a ${'x'.repeat(40_000)}\nnext line`, 500)).toBe('a [REDACTED]\nnext line\n');
    // A key that never ends shows nothing more; one that is only named is text.
    expect(shown(`-----BEGIN PRIVATE KEY-----\n${`${'QUJD'.repeat(16)}\n`.repeat(400)}`, 500)).toBe('[REDACTED]');
    expect(shown('It starts with `-----BEGIN PRIVATE KEY-----` and then the body.', 5)).toBe('It starts with `-----BEGIN PRIVATE KEY-----` and then the body.\n');
  });

  it('goes on from a whole line after text was left out, and shows no rest of a key', () => {
    const redaction = new LiveRedaction(() => []);
    expect(redaction.add('first lines\n')).toBe('first lines\n');
    redaction.skip();
    expect(redaction.add(`cret-value\n${'QUJD'.repeat(16)}\nQUJDQUJDQUJDQUJDQUJD==\n`)).toBe('');
    expect(redaction.add('-----END PRIVATE KEY-----\nline 9000\nline 9001')).toBe('line 9000\nline ');
  });
});
