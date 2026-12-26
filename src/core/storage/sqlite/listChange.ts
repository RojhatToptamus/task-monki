/** What a write did to a list of stored records. `before` is the record that a written one replaces, none where it is new. */
export interface ListChange<T> {
  written: ReadonlyArray<{ record: T; before?: T }>;
  removed: readonly T[];
}

/**
 * Finds what changed between two lists by the objects alone. No stored record changes in place, a write puts another
 * one in its place, so the equal beginning and the equal end cost one comparison of objects each, and an unchanged
 * record is never looked into.
 */
export function listChange<T extends { id: string }>(previous: readonly T[], next: readonly T[]): ListChange<T> {
  if (previous === next) return { written: [], removed: [] };
  let start = 0;
  let [previousEnd, nextEnd] = [previous.length, next.length];
  while (start < previousEnd && start < nextEnd && previous[start] === next[start]) start += 1;
  while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === next[nextEnd - 1]) {
    previousEnd -= 1;
    nextEnd -= 1;
  }
  const left = new Map(previous.slice(start, previousEnd).map((record) => [record.id, record]));
  const written: Array<{ record: T; before?: T }> = [];
  for (const record of next.slice(start, nextEnd)) {
    const before = left.get(record.id);
    left.delete(record.id);
    if (before !== record) written.push(before ? { record, before } : { record });
  }
  return { written, removed: [...left.values()] };
}
