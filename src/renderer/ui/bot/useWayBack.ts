import { useRef } from 'react';

/**
 * Where the focus goes when a field that stood in the place of a row closes: to what stands there again. Without it the keys would
 * begin at the top of the window.
 */
export function useWayBack(): { leave(id: string): void; at(...ids: string[]): (element: HTMLElement | null) => void } {
  const to = useRef<string>(undefined);
  return {
    leave: (id) => { to.current = id; },
    at: (...ids) => (element) => {
      if (!element || to.current === undefined || !ids.includes(to.current)) return;
      to.current = undefined;
      (element instanceof HTMLButtonElement ? element : element.querySelector('button'))?.focus();
    }
  };
}
