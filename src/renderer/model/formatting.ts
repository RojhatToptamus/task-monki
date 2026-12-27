const WORD_OVERRIDES = new Map<string, string>([
  ['api', 'API'],
  ['ci', 'CI'],
  ['id', 'ID'],
  ['json', 'JSON'],
  ['mcp', 'MCP'],
  ['pr', 'PR'],
  ['sha', 'SHA'],
  ['url', 'URL']
]);

export function humanizeEnum(value: string): string {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) {
    return '—';
  }

  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      const override = WORD_OVERRIDES.get(lower);
      if (override) {
        return override;
      }
      return index === 0 ? capitalize(lower) : lower;
    })
    .join(' ');
}

export function formatStatusValue(value: string): string {
  if (value === '—') {
    return value;
  }
  if (looksLikeInternalEnum(value)) {
    return humanizeEnum(value);
  }
  return value;
}

/** "file" or "files", for a count. */
export function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

/** "1 file" or "3 files". */
export function pluralize(count: number, word: string): string {
  return `${count} ${plural(count, word)}`;
}

/**
 * A moment as a line says it: its time today, its day before that ("Oct 28"), and which of the
 * two, for the words around it ("at 14:02", "on Oct 28"). Undefined for no time.
 */
export function clockOrDay(value: string, now = new Date()): { text: string; today: boolean } | undefined {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const today = date.toDateString() === now.toDateString();
  return {
    text: new Intl.DateTimeFormat(undefined, today ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' }).format(date),
    today
  };
}

/** A time that comes: the clock, and its day where that is not soon ("16:00", "Thu 16:00"). */
export function comingTime(at: string, now = Date.now()): string {
  const far = Date.parse(at) - now > 20 * 3_600_000;
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...(far ? { weekday: 'short' as const } : {}) }).format(new Date(at));
}

/**
 * A device sign-in's code in groups of four, as people read and compare it: ABCD-EFGH. The hub
 * takes it with or without the dash.
 */
export function groupedCode(code: string): string {
  return code.replace(/[^0-9A-Za-z]/gu, '').toUpperCase().match(/.{1,4}/gu)?.join('-') ?? '';
}

/** A commit hash shortened the way Git shows it. */
export function shortSha(sha: string | undefined): string | undefined {
  return sha ? sha.slice(0, 7) : undefined;
}

export function looksLikeInternalEnum(value: string): boolean {
  return value.includes('_') || /^[A-Z]+$/.test(value);
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** A base the pull request fell behind or conflicts with, as the Now panel, the record and the Inbox say it. */
export function baseMovedLine(reason: 'BEHIND' | 'CONFLICTS', base: string | undefined): string {
  if (reason === 'CONFLICTS') return base ? `Conflicts with ${base}` : 'Conflicts';
  return base ? `Behind ${base}` : 'Behind its base';
}

/** Names as a sentence lists them: "alice", "alice and bob", "alice, bob and 2 more". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/**
 * Where a comment points in the diff, as the agent and the person read it. The
 * person's own comments sit on the old side only on removed lines; a platform's
 * thread there can sit on any line of the old file, so it names the old file.
 */
export function formatCommentLocation(
  comment: { path: string; side?: 'NEW' | 'OLD'; line?: number; endLine?: number },
  oldSide: 'removed' | 'old' = 'removed'
): string {
  if (!comment.line) return `${comment.path} (whole file)`;
  const range = Boolean(comment.endLine && comment.endLine > comment.line);
  const lines = range ? `${comment.line}-${comment.endLine}` : `${comment.line}`;
  return comment.side === 'OLD'
    ? `${comment.path} (${oldSide} line${range ? 's' : ''} ${lines})`
    : `${comment.path}:${lines}`;
}

/**
 * A person as the app names them: their name, or, where they set none and the hub names them by
 * their address, the part before the @. The whole address stays for where it is the subject.
 */
export function personName(name: string): string {
  const trimmed = name.trim();
  return /^[^@\s]+@[^@\s]+$/u.test(trimmed) ? trimmed.slice(0, trimmed.indexOf('@')) : name;
}

/**
 * A person's initials for their avatar, from a name, an account or an address: "Dana Kim",
 * "DanaKim" and "dana.kim@acme" read DK, "github-actions[bot]" GA, "octocat" O.
 */
export function personInitials(name: string | undefined): string {
  const words = personName(name ?? '')
    .replace(/\[bot\]$/iu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[\s._-]+/u)
    .filter(Boolean);
  return words.slice(0, 2).map((word) => [...word][0]!.toUpperCase()).join('') || '?';
}
