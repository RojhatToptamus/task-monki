import { describe, expect, it } from 'vitest';
import { redactCredentialText } from './AgentCredentialRedaction';

describe('redactCredentialText', () => {
  it('reads text a repository controls in linear time and still finds the credentials in it', () => {
    // A job log or a file can hold these shapes; each made a pattern read on from every word boundary.
    for (const hostile of ['a-'.repeat(100_000), 'eyJ-'.repeat(50_000)]) {
      const startedAt = performance.now();
      expect(redactCredentialText(`${hostile} OPENAI_API_KEY=opaque-provider-key`)).toBe(`${hostile} OPENAI_API_KEY=[REDACTED]`);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
    }
    // A name's prefix of any depth, joined by either separator, still names the credential.
    expect(redactCredentialText('MY_TEAM_SERVICE_PROD_EU_WEST_1_DB_ADMIN_PASSWORD=hunter2 my-app-client-secret: abc'))
      .toBe('MY_TEAM_SERVICE_PROD_EU_WEST_1_DB_ADMIN_PASSWORD=[REDACTED] my-app-client-secret: [REDACTED]');
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    expect(redactCredentialText(`token ${jwt} "${jwt}" url=https://example.test/?t=${jwt}`))
      .toBe('token [REDACTED] "[REDACTED]" url=https://example.test/?t=[REDACTED]');
    // A JWT right after a hyphen, as a flag or a joined name writes it.
    expect(redactCredentialText(`--jwt-${jwt} --${jwt}`)).toBe('--jwt-[REDACTED] --[REDACTED]');
    // A key of many beginnings that never end, and a name of many segments, are each read once.
    expect(() => redactCredentialText('a_'.repeat(4 * 1024 * 1024))).not.toThrow();
    const startedAt = performance.now();
    redactCredentialText('-----BEGIN PRIVATE KEY-----\nAAAA\n'.repeat(12_000));
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it('finds the credentials that come in shapes of their own', () => {
    const key = `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(3)}\n-----END PRIVATE KEY-----`;
    // A GitHub installation token as issued since 2026, whole: its JWT's header is predictable, so the rest is the secret.
    const installation = `ghs_1234567_eyJhbGciOiJSUzI1NiJ9.${'eyJpc3MiOiJnaXRodWIifQ-_'.repeat(12)}.${'c2lnbmF0dXJl_-'.repeat(8)}`;
    expect(redactCredentialText([
      `loaded ${key}`,
      `fetch failed with ${installation}. Then retried.`,
      `pushed with ${installation} now`,
      'sk_live_51HxQ2abcdefghijkl xoxb-1234567890-abcdefghij ASIAIOSFODNN7EXAMPLE',
      `//registry.npmjs.org/:_authToken=npm_${'a'.repeat(36)}`,
      '{"cookie": "pref=\\"dark\\"; sid=SECRET123", "path": "/"}',
      '{"password": "ab\\"cd ef", "user": "app"}'
    ].join('\n'))).toBe([
      'loaded [REDACTED]',
      'fetch failed with [REDACTED]. Then retried.',
      'pushed with [REDACTED] now',
      '[REDACTED] [REDACTED] [REDACTED]',
      '//registry.npmjs.org/:_authToken=[REDACTED]',
      '{"cookie": "[REDACTED]", "path": "/"}',
      '{"password": "[REDACTED]", "user": "app"}'
    ].join('\n'));
  });

  it('keeps what only looks like a credential, as an agent\'s code, tests and settings hold it', () => {
    // An agent's transcript is stored as redacted: anything taken here is lost.
    for (const kept of [
      'const PEM_HEADER = "-----BEGIN PRIVATE KEY-----";\nconst x = 1;',
      'Markers: -----BEGIN PRIVATE KEY----- and -----END PRIVATE KEY-----.',
      'if (newPassword === confirmPassword) return; idToken: string; withCredentials: true; maxToken: 4096',
      '{"nextPageToken": "CAoQAA", "num_pass": 3, "pass": 12}',
      '--- PASS: TestLogin (0.00s)',
      'gh auth login --with-token < token.txt',
      'PASSWORD=\nNEXT_PUBLIC_URL=http://x',
      // A scheme or a header named in prose, with the words after it.
      'Basic setup works, the bearer of bad news, and Basic self-hosted or Bearer access_token handling.',
      'We set the cookie: it expires daily, and the authorization: step comes next.',
      'Cookie:\n\nThe next paragraph stays.',
      '(Basic auth) and [Bearer tokens] and \'Bearer auth\'.\nUse HTTP Basic auth',
      // Code that names a variable or a property after a header.
      'const authorization = token ? `Bearer ${token}` : undefined;',
      'authorization = request.headers.get("Authorization")',
      'req.headers.authorization = bearerToken; self.authorization = AuthorizationManager(config)',
      'document.cookie = `${name}=${value}`;'
    ]) expect(redactCredentialText(kept)).toBe(kept);
  });

  it('still takes a scheme\'s or a header\'s credential, as requests, logs and code write it', () => {
    expect(redactCredentialText([
      'Authorization: Bearer abc123def456ghi789',
      'Proxy-Authorization: Basic Zm9vOmJhcg==',
      '> Cookie: session=abc123; theme=dark',
      '< set-cookie: sid=s3cr3t; HttpOnly',
      `curl -H 'Authorization: Bearer abc123def456' -H "Cookie: sid=x9y8z7" https://api.example.test`,
      "fetch(url, { headers: { authorization: 'Bearer live-token-123' } })",
      'token Basic dXNlcjpwYXNz then Bearer eyJhbGciOiJIUzI1NiJ9.e30.c2lnbmF0dXJl',
      // Logged within a line, by curl over HTTP/2, Python's http.client, Java, Android and a printed Go map.
      '* [HTTP/2] [1] [cookie: sid=8f2a9c1d7e4b]',
      'header: Set-Cookie: sessionid=k2j3h4g5f6d7; HttpOnly',
      'http-outgoing-0 >> Cookie: JSESSIONID=1A2B3C4D',
      '10-28 10:00:01 D/OkHttp: Cookie: sid=abcdef',
      'map[Authorization:[Bearer abc123] Cookie:[sid=s3cr3tvalue]]',
      'request Authorization: SSWS 00QCjAl4MlV-WPXM',
      'request Authorization: Bot MTk4NjIy.Cl2FMQ.ZnCjm1',
      'got Authorization: lin_api_0123456789abcdef from the env',
      '> X-Authorization: 0123456789abcdef',
      // In code, a short value that closes its quote.
      `headers.Set("Authorization", "Bearer changeme")`,
      'b"GET / HTTP/1.1\\r\\nAuthorization: Bearer devtoken\\r\\n"',
      'API_AUTH=Bearer s3cr3t'
    ].join('\n'))).toBe([
      'Authorization: [REDACTED]',
      'Proxy-Authorization: [REDACTED]',
      '> Cookie: [REDACTED]',
      '< set-cookie: [REDACTED]',
      `curl -H 'Authorization: [REDACTED]' -H "Cookie: [REDACTED]" https://api.example.test`,
      "fetch(url, { headers: { authorization: '[REDACTED]' } })",
      'token Basic [REDACTED] then Bearer [REDACTED]',
      '* [HTTP/2] [1] [cookie: [REDACTED]]',
      'header: Set-Cookie: [REDACTED]',
      'http-outgoing-0 >> Cookie: [REDACTED]',
      '10-28 10:00:01 D/OkHttp: Cookie: [REDACTED]',
      'map[Authorization:[Bearer [REDACTED]] Cookie:[[REDACTED]]]',
      'request Authorization: [REDACTED]',
      'request Authorization: [REDACTED]',
      'got Authorization: [REDACTED] from the env',
      '> X-Authorization: [REDACTED]',
      `headers.Set("Authorization", "Bearer [REDACTED]")`,
      'b"GET / HTTP/1.1\\r\\nAuthorization: Bearer [REDACTED]\\r\\n"',
      'API_AUTH=Bearer [REDACTED]'
    ].join('\n'));
    for (const hostile of [
      'Bearer '.repeat(200_000), '"cookie: '.repeat(100_000), '\ncookie: x'.repeat(100_000), `Basic ${'aB'.repeat(500_000)}`,
      '-cookie:x'.repeat(50_000), 'authorization: x'.repeat(50_000), 'Authorization=Bearer '.repeat(50_000)
    ]) {
      const startedAt = performance.now();
      redactCredentialText(hostile);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
    }
  });
});
