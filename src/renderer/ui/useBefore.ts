import { useEffect, useReducer } from 'react';

/**
 * Whether `until` is still ahead. The component renders again once it passes, by one timer that
 * ends with the component or a new `until`; nothing polls.
 */
export function useBefore(until: Date | undefined): boolean {
  const [, passed] = useReducer((count: number) => count + 1, 0);
  const at = until?.getTime();
  useEffect(() => {
    if (at === undefined) return;
    const wait = at - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(passed, wait);
    return () => clearTimeout(timer);
  }, [at]);
  return at !== undefined && at > Date.now();
}
