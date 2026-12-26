import type { FormEvent } from 'react';

/** A form that the app sends itself: the page stays. */
export const sends = (send: () => void) => (event: FormEvent) => {
  event.preventDefault();
  send();
};
