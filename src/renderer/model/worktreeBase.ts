import type { WorktreeBaseOption } from '../../shared/contracts';

/** What became of a base since the person chose it, and what they do now: `next`, the step that waits for them. */
export function movedBaseWords(base: WorktreeBaseOption, now: WorktreeBaseOption | undefined, next: string): string {
  const at = base.sha.slice(0, 12);
  return now ? `${base.displayName} moved from ${at} to ${now.sha.slice(0, 12)}. Check the new commit, then ${next}.`
    : `${base.displayName} at ${at} is no longer available. Choose another base.`;
}
