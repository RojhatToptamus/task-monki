import { REDACTED_CREDENTIAL } from '../../shared/agent';
import { redactGitHostTokens } from '../../shared/gitHost';

export { REDACTED_CREDENTIAL };

const NON_SECRET_DESCRIPTOR_SUFFIX =
  /(?:status|state|type|count|name|required|available|enabled|supported|id|policy)$/u;
const TOKEN_ACCOUNTING_FIELD =
  /(?:input|output|total|cached|reasoning|completion|prompt|max|min)tokens?$/u;
const PAGINATION_TOKEN_FIELD = /(?:page|continuation)token$/u;
const PAIRED_CREDENTIAL_DESCRIPTOR_FIELDS = new Set([
  'env',
  'envname',
  'header',
  'headername',
  'id',
  'key',
  'name',
  'variable',
  'variablename'
]);
const PAIRED_CREDENTIAL_VALUE_FIELDS = new Set([
  'currentvalue',
  'defaultvalue',
  'value'
]);

/**
 * Returns whether a field name conventionally carries credential material.
 * Call {@link shouldRedactCredentialField} when the field value is available
 * so boolean capability descriptors can be preserved.
 */
export function isSensitiveCredentialFieldName(fieldName: string): boolean {
  const normalized = normalizeCredentialFieldName(fieldName);
  if (!normalized) return false;

  if (
    NON_SECRET_DESCRIPTOR_SUFFIX.test(normalized) ||
    TOKEN_ACCOUNTING_FIELD.test(normalized) ||
    PAGINATION_TOKEN_FIELD.test(normalized)
  ) {
    return false;
  }

  if (
    normalized.includes('authorization') ||
    normalized.includes('password') ||
    normalized.includes('passphrase') ||
    normalized.includes('secret') ||
    normalized.includes('credential') ||
    normalized.includes('cookie') ||
    normalized.includes('apikey') ||
    normalized.includes('privatekey') ||
    normalized === 'proxyauthorization' ||
    normalized === 'passwd' ||
    normalized === 'setcookie'
  ) {
    return true;
  }

  return (
    /(?:auth|access|refresh|identity|id|session|bearer|csrf|xsrf|security|oauth|api|personalaccess)token$/u.test(
      normalized
    ) || /token$/u.test(normalized)
  );
}

export function shouldRedactCredentialField(
  fieldName: string,
  value: unknown
): boolean {
  if (!isSensitiveCredentialFieldName(fieldName)) return false;
  // Boolean protocol descriptors such as `isSecret` carry classification,
  // not credential material. Replacing them with a truthy string corrupts the
  // typed request and can invert a fail-closed policy decision.
  return typeof value !== 'boolean';
}

/**
 * Handles structures such as `{ name: 'OPENAI_API_KEY', value: '...' }`,
 * `{ key: 'Authorization', value: '...' }`, and ACP config selectors.
 */
export function shouldRedactCredentialRecordEntry(
  record: Record<string, unknown>,
  fieldName: string,
  value: unknown
): boolean {
  if (shouldRedactCredentialField(fieldName, value)) return true;
  if (
    !PAIRED_CREDENTIAL_VALUE_FIELDS.has(
      normalizeCredentialFieldName(fieldName)
    )
  ) {
    return false;
  }

  return Object.entries(record).some(([candidateField, candidateValue]) => {
    if (
      !PAIRED_CREDENTIAL_DESCRIPTOR_FIELDS.has(
        normalizeCredentialFieldName(candidateField)
      ) ||
      typeof candidateValue !== 'string'
    ) {
      return false;
    }
    return shouldRedactCredentialField(candidateValue, value);
  });
}

export function normalizeCredentialFieldName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

/**
 * A private key's block of key material: a base64 run within its first lines, and nothing but
 * base64, header lines such as `Proc-Type: 4,ENCRYPTED` and a log's `[source] ` labels until its
 * end. Markers named in code or prose are not one. A body never runs past another block's
 * beginning, so beginnings without an end are each read once.
 */
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?=[\s\S]{0,300}?[A-Za-z0-9+/=]{40})(?:[A-Za-z0-9+/=\s:,._[\]]|-(?!----BEGIN ))*?-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/gu;

/** A value written as a token: 16 characters, or 8 with a digit, `+`, `/`, `=` or a capital inside it. */
const TOKEN_SHAPE = String.raw`(?:(?=[A-Za-z0-9._~+/=:-]{16})|(?=[A-Za-z0-9._~+/=:-]{8})(?=[A-Za-z0-9._~+/=:-]*?(?:[0-9+/=]|[a-z][A-Z])))`;
/** Authorization schemes services name, whatever the credential after them looks like, in any of their cases. */
const AUTHORIZATION_SCHEMES = ['bearer', 'basic', 'token', 'digest', 'negotiate', 'ntlm', 'ssws', 'bot', 'key', 'apikey', 'api-key',
  'oauth', 'hmac', 'aws4-hmac-sha256', 'sharedkey', 'signature', 'hawk', 'geniekey']
  .flatMap((scheme) => [scheme, `${scheme[0]!.toUpperCase()}${scheme.slice(1)}`, scheme.toUpperCase()])
  .concat(['OAuth', 'SharedKey', 'ApiKey', 'NTLM', 'GenieKey'])
  .join('|');
/** Words a scheme names in prose, never a credential: "(Basic auth)", "[Bearer tokens]". */
const SCHEME_PROSE = ['auth', 'authentication', 'authorization', 'token', 'tokens', 'scheme', 'schemes', 'header', 'headers',
  'credential', 'credentials', 'access', 'login', 'mode', 'setup']
  .flatMap((word) => [word, `${word[0]!.toUpperCase()}${word.slice(1)}`])
  .join('|');
/** A header's name already followed by a redaction, which the rules after it leave alone. */
const ALREADY_REDACTED = String.raw`(?!(?:[A-Za-z][A-Za-z0-9-]*[ \t]+)?\[REDACTED\])`;

/**
 * Redacts credentials embedded in provider-controlled display or diagnostic
 * text. Runtime adapters pass the exact values inherited by their child
 * process so opaque credentials are covered even when their shape carries no
 * recognizable credential marker.
 *
 * Every pattern runs in time linear in the text, which can be a large log a
 * repository controls: a credential name's prefix repeats only over `_`
 * segments, since a match can start after any `-`, and a JWT starts where a
 * run of its characters starts, or after a `-` with a header that holds none.
 * A name's value stays on its line, and a private key counts only as a block
 * of key material, so code and empty settings that only look like credentials
 * keep their text: an agent's transcript is stored as redacted.
 */
export function redactCredentialText(
  value: string,
  sensitiveValues: readonly string[] = []
): string {
  let redacted = value
    // A scheme's credential: a value as a token is written (16 characters, or 8 with a digit, `+`,
    // `/`, `=` or a capital inside it), or one that closes a quote, bracket, escape or line, as code
    // writes it ('Bearer changeme'). The next word of prose is kept ("Basic setup", "the bearer of
    // bad news").
    .replace(
      new RegExp(String.raw`\b([Bb]earer|[Bb]asic|BEARER|BASIC)[ \t]+(?:${TOKEN_SHAPE}|(?!(?:${SCHEME_PROSE})\b)(?=[A-Za-z0-9._~+/=-]+(?:["'\x60\])\\]|$)))[A-Za-z0-9._~+/=-]+`, 'gmu'),
      (_match, scheme: string) => `${scheme} ${REDACTED_CREDENTIAL}`
    )
    .replace(
      /(^|[^a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)([^/?#\s@]+)@/giu,
      (_match, boundary: string, scheme: string) =>
        `${boundary}${scheme}${REDACTED_CREDENTIAL}@`
    )
    // A header's quoted value after its name, quoted or not: `"cookie": "…"`, `authorization: '…'`.
    .replace(
      /\b((?:x-|proxy-)?(?:authorization|cookie|set-cookie)["']?[ \t]*:[ \t]*)("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')/giu,
      (_match, label: string, value: string) => `${label}${value[0]}${REDACTED_CREDENTIAL}${value[0]}`
    )
    // A header inside quotes, as `-H 'Cookie: …'` writes it: up to the quote.
    .replace(
      /(["'])((?:x-|proxy-)?(?:authorization|cookie|set-cookie)[ \t]*:[ \t]*)(?=[^\s"'])[^"'\r\n]*/giu,
      (_match, quote: string, label: string) => `${quote}${label}${REDACTED_CREDENTIAL}`
    )
    // A header that starts a line, after curl's `>` or `<` too: the rest of the line.
    .replace(
      /^([ \t]*(?:[<>][ \t]*)?(?:x-|proxy-)?(?:authorization|cookie|set-cookie)[ \t]*:[ \t]*)(?=\S)[^\r\n]*/gimu,
      (_match, label: string) => `${label}${REDACTED_CREDENTIAL}`
    )
    // Within a line, as logs and printed maps write it: an authorization with a scheme, a token, or
    // a word and a token; a cookie with its `name=value`. A name in prose keeps the words after it.
    .replace(
      new RegExp(String.raw`\b((?:[Xx]-|[Pp]roxy-|PROXY-)?(?:[Aa]uthorization|AUTHORIZATION)["']?[ \t]*:[ \t]*\[?)${ALREADY_REDACTED}(?:(?:${AUTHORIZATION_SCHEMES})[ \t]+[^\r\n'\x60\]]*|(?:[A-Za-z][A-Za-z0-9-]{0,30}[ \t]+)?${TOKEN_SHAPE}[A-Za-z0-9._~+/=:-]+)`, 'gu'),
      (_match, label: string) => `${label}${REDACTED_CREDENTIAL}`
    )
    // Assigned, as an environment or a query writes it (`AUTHORIZATION=Bearer …`): a scheme and a
    // token only, so code that assigns to a variable of that name keeps its words.
    .replace(
      new RegExp(String.raw`\b((?:[Aa]uthorization|AUTHORIZATION)[ \t]*=[ \t]*)(?:${AUTHORIZATION_SCHEMES})[ \t]+${TOKEN_SHAPE}[A-Za-z0-9._~+/=:-]+`, 'gu'),
      (_match, label: string) => `${label}${REDACTED_CREDENTIAL}`
    )
    .replace(
      new RegExp(String.raw`\b((?:set-)?cookie["']?[ \t]*:[ \t]*\[?)${ALREADY_REDACTED}(?=[^\s=;,:"'\x60\]]{1,256}=)[^\r\n"'\]]*`, 'giu'),
      (_match, label: string) => `${label}${REDACTED_CREDENTIAL}`
    )
    .replace(PRIVATE_KEY_BLOCK, REDACTED_CREDENTIAL)
    .replace(
      /\b((?:(?:[a-z0-9_]*_)?(?:api[_-]?key|auth[_-]?token|oauth[_-]?token|access[_-]?token|refresh[_-]?token|session[_-]?token|personal[_-]?access[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|private[_-]?key|password|passwd|credentials?|secret|token))["']?[ \t]*[:=][ \t]*)("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[^\s,;&"']+)/giu,
      (_match, label: string, value: string) =>
        value.startsWith('"') || value.startsWith("'")
          ? `${label}${value[0]}${REDACTED_CREDENTIAL}${value[0]}`
          : `${label}${REDACTED_CREDENTIAL}`
    );
  redacted = redactGitHostTokens(redacted, REDACTED_CREDENTIAL)
    .replace(
      /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{12,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|xox[abposr]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36}|ASIA[A-Z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{12,}|(?:(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+|(?<=-)eyJ[A-Za-z0-9_]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gu,
      REDACTED_CREDENTIAL
    );
  for (const sensitive of normalizedSensitiveValues(sensitiveValues)) {
    redacted = redacted.split(sensitive).join(REDACTED_CREDENTIAL);
  }
  return redacted;
}

/** Redacts a JSON-compatible provider value without mutating its source. */
export function redactCredentialValue<T>(
  value: T,
  sensitiveValues: readonly string[] = [],
  depth = 0
): T {
  if (typeof value === 'string') {
    return redactCredentialText(value, sensitiveValues) as T;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 64) return REDACTED_CREDENTIAL as T;
  if (Array.isArray(value)) {
    return value.map((entry) =>
      redactCredentialValue(entry, sensitiveValues, depth + 1)
    ) as T;
  }

  const record = value as Record<string, unknown>;
  const redacted: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    const safeKey = redactCredentialText(key, sensitiveValues);
    if (safeKey !== key) continue;
    redacted[safeKey] = shouldRedactCredentialRecordEntry(record, key, entry)
      ? REDACTED_CREDENTIAL
      : redactCredentialValue(entry, sensitiveValues, depth + 1);
  }
  return redacted as T;
}

/** Length of a suffix that may become an exact credential in the next chunk. */
export function credentialPrefixCarryLength(
  value: string,
  sensitiveValues: readonly string[]
): number {
  let longest = 0;
  for (const sensitive of sensitiveValues) {
    const candidateLimit = Math.min(value.length, sensitive.length - 1);
    for (let length = candidateLimit; length > longest; length -= 1) {
      if (value.endsWith(sensitive.slice(0, length))) {
        longest = length;
        break;
      }
    }
  }
  return longest;
}

function normalizedSensitiveValues(values: readonly string[]): string[] {
  return [...new Set(values)]
    .filter((value) => value.length > 0)
    .sort((left, right) => right.length - left.length);
}
