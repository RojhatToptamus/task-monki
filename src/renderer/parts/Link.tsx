import type { ReactNode } from 'react';

/** Words that lead somewhere, in a line of text: `href` out of the app, `onPress` to a place in it, or to more of the same (`opens`). */
export function Link({ children, ...to }: { children: ReactNode } & ({ href: string } | { onPress(): void; opens?: boolean; controls?: string; disabled?: boolean | undefined })) {
  return 'href' in to
    ? <a className="p-link" href={to.href} target="_blank" rel="noreferrer">{children}</a>
    : <button type="button" className="p-link" aria-expanded={to.opens} aria-controls={to.controls} disabled={to.disabled} onClick={to.onPress}>{children}</button>;
}
