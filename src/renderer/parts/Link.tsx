import type { ReactNode } from 'react';
import { Tooltip } from './Tooltip';

/**
 * Words that lead somewhere, in a line of text: `href` out of the app, `onPress` to a place in it, or to more of the same (`opens`). A `word` of a
 * sentence is one that the person can change there.
 */
export function Link({ children, ...to }: { children: ReactNode } & ({ href: string } | { onPress(): void; opens?: boolean; controls?: string; disabled?: boolean | undefined; word?: boolean })) {
  return 'href' in to
    ? <a className="p-link" href={to.href} target="_blank" rel="noreferrer">{children}</a>
    : <button type="button" className={to.word ? 'p-word' : 'p-link'} aria-expanded={to.opens} aria-controls={to.controls} disabled={to.disabled} onClick={to.onPress}>{children}</button>;
}

/** A `word` of a sentence with the mark that follows it. A line would break between the two, and the next one begin with a full stop. */
export function Ended({ mark, children }: { mark: '.' | ','; children: ReactNode }) {
  return <span className="p-ended">{children}{mark}</span>;
}

/** Words of a sentence that belong to a place on the page. They break with the sentence. `onPoint` says when somebody points at them. */
export function Term({ label, onPoint, onPress, children }: { label: string; onPoint(here: boolean): void; onPress(): void; children: ReactNode }) {
  return (
    <Tooltip label={label} side="top">
      <span role="button" tabIndex={0} className="p-term" onPointerEnter={() => onPoint(true)} onPointerLeave={() => onPoint(false)} onFocus={() => onPoint(true)} onBlur={() => onPoint(false)}
        onClick={onPress} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPress(); } }}>{children}</span>
    </Tooltip>
  );
}
