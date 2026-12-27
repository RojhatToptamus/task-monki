/** A time that comes: the clock, and its day where that is not soon ("16:00", "Thu 16:00"). */
export function comingTime(at: string, now = Date.now()): string {
  const far = Date.parse(at) - now > 20 * 3_600_000;
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...(far ? { weekday: 'short' as const } : {}) }).format(new Date(at));
}
