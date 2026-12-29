import { pluralize } from '../formatting';

const MINUTE = 60_000;

/** How long ago something began, as a row has room for: "Now", "12 min", "3 h", "2 days". */
export function since(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / MINUTE);
  if (!(minutes >= 1)) return 'Now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : pluralize(Math.floor(hours / 24), 'day');
}

/** How long something took: "40 min", "3 h 41 min", "2 days". */
export function formatSpan(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  if (minutes >= 48 * 60) return pluralize(Math.round(minutes / 1_440), 'day');
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

/** A time that is over: the clock, and its day where that was not lately ("02:10", "Thu 02:10"). */
export function pastTime(at: string, now = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...(now - Date.parse(at) > 20 * 60 * MINUTE ? { weekday: 'short' as const } : {}) }).format(new Date(at));
}

/** The time of the day, as the system writes it. */
export function formatClock(at: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(at));
}
