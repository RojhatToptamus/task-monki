/**
 * Whether two values store the same: a missing key and an undefined one are the same, and the order of keys
 * means nothing. It stops at the first difference and builds no text, because each write compares the whole
 * history of the app, which only grows.
 */
export function sameRecord(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameRecord(item, right[index]));
  }
  const [mine, theirs] = [left as Record<string, unknown>, right as Record<string, unknown>];
  for (const key in mine) if (!sameRecord(mine[key], theirs[key])) return false;
  for (const key in theirs) if (theirs[key] !== undefined && mine[key] === undefined) return false;
  return true;
}
