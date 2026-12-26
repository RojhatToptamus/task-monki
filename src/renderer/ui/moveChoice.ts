import type { KeyboardEvent } from 'react';

/** The arrow keys, Home and End move along a row of buttons and choose, as in a group of radio buttons. */
export function moveChoice(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[event.key];
  if (step === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = buttons.at(step === -Infinity ? 0 : step === Infinity ? -1 : (at + step) % buttons.length);
  next?.focus();
  next?.click();
}
