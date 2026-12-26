import { redactGitHostTokens } from '../../shared/gitHost';

export function sanitizeEnvironment(
  source: NodeJS.ProcessEnv,
  additionalAllowedKeys: readonly string[] = []
): NodeJS.ProcessEnv {
  const allowedKeys = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TMPDIR',
    'LANG',
    'LC_ALL'
  ];

  const next: NodeJS.ProcessEnv = {};
  for (const key of new Set([...allowedKeys, ...additionalAllowedKeys])) {
    if (!key || key.includes('=') || key.includes('\0')) {
      throw new Error(`Invalid environment allowlist key: ${JSON.stringify(key)}`);
    }
    if (source[key] !== undefined) {
      next[key] = source[key];
    }
  }

  return next;
}

/**
 * Redacts exact runtime credentials plus common credential-shaped diagnostics
 * before a child-process tail can enter durable or renderer-visible state.
 */
export function redactProcessDiagnostic(
  value: string,
  sensitiveValues: readonly string[] = []
): string {
  let redacted = value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '$1 [REDACTED]')
    .replace(
      /\b([a-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:orization)?|password|client[_-]?secret|session[_-]?secret|token|secret|cookie))\b(["']?\s*[:=]\s*)(["']?)[^"'\s,;]+\3/giu,
      '$1$2$3[REDACTED]$3'
    );
  redacted = redactGitHostTokens(redacted, '[REDACTED]')
    .replace(
      /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gu,
      '[REDACTED]'
    )
    .replace(
      /(^|[^a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)([^/?#\s@]+)@/giu,
      '$1$2[REDACTED]@'
    );
  const exactValues = [...new Set(sensitiveValues)]
    .filter((sensitive) => sensitive.length > 0)
    .sort((left, right) => right.length - left.length);
  for (const sensitive of exactValues) {
    redacted = redacted.split(sensitive).join('[REDACTED]');
  }
  return redacted;
}
