import { useEffect, useState } from 'react';

/** The time since `since`, once a second: 0:24, or 1h 4m for a long one. */
export function useClock(since: string): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [since]);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1_000)) || 0;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}
