import { useRef } from 'react';

/** The value as the page was drawn last, for work that goes on past one drawing. */
export function useLatest<T>(value: T): { readonly current: T } {
  const latest = useRef(value);
  latest.current = value;
  return latest;
}
