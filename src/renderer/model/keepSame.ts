/**
 * `next`, where all that says the same as in `before` is the very same value. Each read of a host brings its records anew, and
 * only what really changed is worked out and drawn again. Records are told apart by their `id`, wherever they stand in a list.
 */
export function keepSame<T>(before: unknown, next: T): T {
  if (Object.is(before, next) || typeof before !== 'object' || typeof next !== 'object' || before === null || next === null) return next;
  if (Array.isArray(next)) return (Array.isArray(before) ? keepList(before, next) : next) as T;
  if (Array.isArray(before) || !isPlain(before) || !isPlain(next)) return next;
  const known = before as Record<string, unknown>;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(known).length;
  const kept: Record<string, unknown> = {};
  for (const key of keys) {
    const value = (next as Record<string, unknown>)[key];
    kept[key] = keepSame(known[key], value);
    same &&= Object.hasOwn(known, key) && Object.is(kept[key], known[key]);
  }
  return (same ? before : kept) as T;
}

function keepList(before: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  let same = before.length === next.length;
  let byId: Map<string, unknown> | undefined;
  const kept = next.map((entry, index) => {
    const there = before[index];
    if (Object.is(there, entry)) return entry;
    const id = idOf(entry);
    if (id !== undefined && idOf(there) !== id) byId ??= new Map(before.flatMap((known) => (idOf(known) === undefined ? [] : [[idOf(known)!, known] as const])));
    const value = keepSame(id === undefined || idOf(there) === id ? there : byId?.get(id), entry);
    same &&= Object.is(value, there);
    return value;
  });
  return same ? before : kept;
}

function idOf(value: unknown): string | undefined {
  const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : undefined;
  return typeof id === 'string' ? id : undefined;
}

/** A record of data. Anything else, such as a Map or bytes, is taken as it comes. */
function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
