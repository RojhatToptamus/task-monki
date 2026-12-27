import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Whether a box scrolls now, in either direction. A person who moves by the keys stops at it only then: a stop with nothing to
 * scroll is one more press on the way through a long answer. Its size and its content can change that at any time.
 */
export function useScrollStop(box: RefObject<HTMLElement | null>): { tabIndex?: 0 } {
  // Where nothing can be measured it is a stop, so nobody is kept from it.
  const [scrolls, setScrolls] = useState(typeof ResizeObserver === 'undefined');
  const seen = useRef(false);
  const look = useRef(() => {
    const { current } = box;
    if (current) setScrolls(current.scrollWidth > current.clientWidth + 1 || current.scrollHeight > current.clientHeight + 1);
  });
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return undefined;
    // It is told first once the box is drawn, so what is out of sight costs no layout.
    const observer = new ResizeObserver(() => {
      seen.current = true;
      look.current();
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [box]);
  // Content that grows in a box of the same size. Once it scrolls, more of it changes nothing.
  useLayoutEffect(() => { if (seen.current && !scrolls) look.current(); });
  return scrolls ? { tabIndex: 0 } : {};
}
