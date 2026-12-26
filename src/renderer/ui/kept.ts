import { useCallback, useState } from 'react';

/** The most answers one source keeps; the one unused longest goes first. */
const KEPT = 20;

/** What each source (a host) last answered, by what was asked, for as long as the page lives. */
const answers = new WeakMap<object, Map<string, unknown>>();

/** The last answer to `key`, now the one used last. */
export function kept<T>(source: object, key: string): T | undefined {
  const known = answers.get(source);
  if (!known?.has(key)) return undefined;
  const value = known.get(key) as T;
  known.delete(key);
  known.set(key, value);
  return value;
}

export function keep(source: object, key: string, value: unknown): void {
  const known = answers.get(source) ?? new Map<string, unknown>();
  answers.set(source, known);
  known.delete(key);
  known.set(key, value);
  if (known.size > KEPT) known.delete(known.keys().next().value!);
}

/** The answer to `key` is known to be old: a surface opened again waits for a new one. */
export function forget(source: object, key: string): void {
  answers.get(source)?.delete(key);
}

/**
 * A surface's last answer from its host, and how it takes a newer one: a surface opened again shows
 * what it showed, in its first frame, while it reads again (DESIGN.md §6.3). Undefined until the
 * first answer to `key`.
 */
export function useKept<T>(source: object, key: string): [T | undefined, (value: T) => void] {
  const [, changed] = useState(0);
  const take = useCallback((value: T) => {
    keep(source, key, value);
    changed((count) => count + 1);
  }, [source, key]);
  return [kept<T>(source, key), take];
}
