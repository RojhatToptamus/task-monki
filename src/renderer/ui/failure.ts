import { errorDetail, HostRequestError } from '../api/hostTransports';
import { failureMessage } from '../model/failureMessage';

/** A failure for a toast: what it says, and the words behind it to copy. */
export function failureNotice(caught: unknown, fallback: string): { message: string; action?: { label: string; onSelect(): void } } {
  const message = failureMessage(caught, fallback);
  const detail = errorDetail(caught);
  if (detail === undefined) return { message };
  return { message, action: { label: 'Copy details', onSelect: () => void navigator.clipboard?.writeText(detail) } };
}

/** The refusal behind a failure, as the hub or the runner coded it, kept as its cause where it was reworded. */
export function refusalCode(caught: unknown): string | undefined {
  const refused = caught instanceof Error && caught.cause instanceof HostRequestError ? caught.cause : caught;
  return refused instanceof HostRequestError ? refused.code : undefined;
}
