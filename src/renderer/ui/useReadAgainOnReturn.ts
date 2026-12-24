import { useCallback, useEffect, useRef } from 'react';

/**
 * Reads again once the person comes back to Task Monki after a page it opened elsewhere: GitHub's
 * page for an installation, in a new tab or the system browser, where they choose its repositories.
 * The returned function is called as the page opens; the next time the window regains focus
 * or becomes visible, `read` runs once. Nothing polls.
 */
export function useReadAgainOnReturn(read: () => void): () => void {
  const armed = useRef(false);
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  }, [read]);
  useEffect(() => {
    const returned = () => {
      if (!armed.current || document.visibilityState === 'hidden') return;
      armed.current = false;
      latest.current();
    };
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    return () => {
      window.removeEventListener('focus', returned);
      document.removeEventListener('visibilitychange', returned);
    };
  }, []);
  return useCallback(() => {
    armed.current = true;
  }, []);
}
