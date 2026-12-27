import type { Notify } from './NotifyContext';

/** Does a step for each of several at once: which of them it was done for, and why the first of the others failed. */
export async function forEach(ids: readonly string[], work: (id: string) => Promise<unknown>): Promise<{ done: string[]; failure?: { reason: unknown } }> {
  const results = await Promise.allSettled(ids.map(async (id) => work(id)));
  const failed = results.find((result) => result.status === 'rejected');
  return { done: ids.filter((_id, index) => results[index]!.status === 'fulfilled'), ...(failed ? { failure: { reason: failed.reason as unknown } } : {}) };
}

/** Says that several left their list, with the one step that brings them all back. `working` stayed, because an agent works on them. */
export function sayArchived(notify: Notify, words: { One: string; many: string }, { gone, working, undo }: { gone: number; working: number; undo(): void }): void {
  if (!gone) return;
  notify(`${gone === 1 ? words.One : `${gone} ${words.many}`} archived.${working ? ` ${working} ${working === 1 ? 'is' : 'are'} still running.` : ''}`, 'success', { label: 'Undo', onSelect: undo });
}
