import { describe, expect, it } from 'vitest';
import { redactProcessDiagnostic, sanitizeEnvironment } from './ProcessSupervisor';

describe('a provider process\'s environment and diagnostics', () => {
  it('only forwards explicitly named runtime environment keys', () => {
    expect(
      sanitizeEnvironment(
        {
          PATH: '/bin',
          CODEX_HOME: '/codex/provider-state',
          XAI_API_KEY: 'runtime-secret',
          UNRELATED_API_KEY: 'must-not-pass'
        },
        ['XAI_API_KEY']
      )
    ).toEqual({
      PATH: '/bin',
      XAI_API_KEY: 'runtime-secret'
    });
  });

  it('keeps Codex state out of the portable base unless a runtime explicitly opts in', () => {
    const source = { PATH: '/bin', CODEX_HOME: '/codex/provider-state' };

    expect(sanitizeEnvironment(source)).toEqual({ PATH: '/bin' });
    expect(sanitizeEnvironment(source, ['CODEX_HOME'])).toEqual(source);
  });

  it('rejects malformed runtime environment allowlist keys', () => {
    expect(() => sanitizeEnvironment({}, ['BAD=KEY'])).toThrow(
      'Invalid environment allowlist key'
    );
  });

  it('redacts exact and credential-shaped process diagnostics', () => {
    const diagnostic = redactProcessDiagnostic(
      'token=oauth-value Bearer abc.def-123 password=hunter2 ' +
        'OPENAI_API_KEY=openai-value "refresh_token":"refresh-value" ' +
        'sk-ant-abcdefghijklmnop postgres://user:secret@localhost/db ' +
        'opaque=abcdefgh pin=q ' +
        // A GitHub installation token as issued since 2026, its signature ending on dashes.
        'fetch ghs_1234567_eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJnaXRodWIifQ.c2lnbmF0dXJl-- failed ' +
        'remote: glpat-abcdefghijklmnopqrst github_pat_11ABCDEFGHIJKLMNOPQRSTUV glagent-abcdefghijklmnopqrst',
      ['oauth-value', 'abcd', 'abcdefgh', 'q']
    );

    expect(diagnostic).not.toContain('oauth-value');
    expect(diagnostic).not.toContain('abc.def-123');
    expect(diagnostic).not.toContain('hunter2');
    expect(diagnostic).not.toContain('openai-value');
    expect(diagnostic).not.toContain('refresh-value');
    expect(diagnostic).not.toContain('sk-ant-abcdefghijklmnop');
    expect(diagnostic).not.toContain('user:secret@');
    expect(diagnostic).toContain('fetch [REDACTED] failed');
    expect(diagnostic).toContain('remote: [REDACTED] [REDACTED] [REDACTED]');
    expect(diagnostic).not.toContain('[REDACTED]ef');
    expect(diagnostic).toContain('pin=[REDACTED]');
    expect(diagnostic).toContain('"refresh_token":"[REDACTED]"');
    expect(diagnostic.match(/\[REDACTED\]/gu)?.length).toBeGreaterThanOrEqual(9);
  });

  it('redacts URI userinfo in linear time while preserving ordinary URLs', () => {
    const benignPrefix = 'v'.repeat(128 * 1024);
    const input =
      `${benignPrefix}\n` +
      'remote=(https://user:password@example.test/path) ' +
      'public=https://example.test/docs';
    const startedAt = performance.now();

    const diagnostic = redactProcessDiagnostic(input);

    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(diagnostic).toBe(
      `${benignPrefix}\n` +
        'remote=(https://[REDACTED]@example.test/path) ' +
        'public=https://example.test/docs'
    );
  });
});
