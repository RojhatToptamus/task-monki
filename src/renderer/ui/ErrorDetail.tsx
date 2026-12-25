import { DisclosureChevron } from './DisclosureChevron';
import { errorDetail } from '../api/hostTransports';
import { UNWRITTEN_ERROR_MESSAGE } from '../../shared/host/errors';

/** The engine's own words behind a failure, for the person who wants them. */
export function ErrorDetail({ text }: { text: string }) {
  return (
    <details className="tm-raw">
      <summary className="tm-disclosure__label"><DisclosureChevron />Details</summary>
      <pre>{text}</pre>
    </details>
  );
}

/** What a failure says: its own message, else the step that did not work. */
export function failureMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== UNWRITTEN_ERROR_MESSAGE ? caught.message : fallback;
}

/** A failure for a toast: what it says, and the words behind it to copy. */
export function failureNotice(caught: unknown, fallback: string): { message: string; action?: { label: string; onSelect(): void } } {
  const message = failureMessage(caught, fallback);
  const detail = errorDetail(caught);
  if (detail === undefined) return { message };
  return { message, action: { label: 'Copy details', onSelect: () => void navigator.clipboard?.writeText(detail) } };
}
