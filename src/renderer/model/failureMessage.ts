import { UNWRITTEN_ERROR_MESSAGE } from '../../shared/host/errors';

/** What a failure says: its own message, else the step that did not work. */
export function failureMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== UNWRITTEN_ERROR_MESSAGE ? caught.message : fallback;
}
