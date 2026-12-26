import { useCallback } from 'react';
import { failureNotice } from '../ErrorDetail';
import { useNotify } from '../NotifyContext';

/** Runs one of the person's steps in a chat. What its host refused is said in a notice, with the step's own words. */
export function useChatStep(): (work: Promise<unknown> | undefined, fallback?: string) => void {
  const notify = useNotify();
  return useCallback((work, fallback = 'That did not work.') => {
    work?.catch((caught: unknown) => {
      const { message, action } = failureNotice(caught, fallback);
      notify(message, 'error', action);
    });
  }, [notify]);
}
