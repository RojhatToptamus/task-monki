import type { WorktreeBaseOption } from '../../shared/contracts';

/** What became of a base since the person chose it, and what they do now: `next`, the step that waits for them. */
export function movedBaseWords(base: WorktreeBaseOption, now: WorktreeBaseOption | undefined, next: string): string {
  const at = base.sha.slice(0, 12);
  return now ? `${base.displayName} moved from ${at} to ${now.sha.slice(0, 12)}. Check the new commit, then ${next}.`
    : `${base.displayName} at ${at} is no longer available. Choose another base.`;
}

/** The bases as a list offers them, by `keyOf`: the branches of tasks stand under a name of their own, so each says only what tells it from the others. */
export function baseOptions(bases: readonly WorktreeBaseOption[], keyOf: (base: WorktreeBaseOption) => string) {
  return bases.map((base) => {
    const value = keyOf(base);
    if (base.current) return { value, label: base.displayName, note: 'Checked out' };
    if (!base.ofTask) return { value, label: base.displayName };
    const [, id, words] = /^task-monki\/task-([0-9a-f]{8})-(.+)$/u.exec(base.displayName) ?? [];
    return { value, group: 'Tasks', label: words ?? base.displayName, finds: base.displayName, ...(id ? { note: id } : {}) };
  });
}
