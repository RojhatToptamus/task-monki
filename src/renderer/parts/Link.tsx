import type { ReactNode } from 'react';

/** Words that lead somewhere, in a line of text: `href` out of the app, `onPress` to a place in it, or to more of the same (`opens`). */
export function Link({ children, ...to }: { children: ReactNode } & ({ href: string } | { onPress(): void; opens?: boolean; controls?: string })) {
  return 'href' in to
    ? <a className="link-button" href={to.href} target="_blank" rel="noreferrer">{children}</a>
    : <button type="button" className="link-button" aria-expanded={to.opens} aria-controls={to.controls} onClick={to.onPress}>{children}</button>;
}
