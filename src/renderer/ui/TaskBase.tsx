import { useCallback, useEffect, useState } from 'react';
import type { WorktreeBaseOption } from '../../shared/contracts';
import { movedBaseWords } from '../model/worktreeBase';
import { Icon } from '../parts/Icon';
import { Picker, PickerControl } from '../parts/picker';

/** The commit that a detached checkout stands on has no name to choose it by. */
const DETACHED = 'HEAD';
const keyOf = (base: WorktreeBaseOption) => base.refName ?? DETACHED;

export interface TaskBase {
  /** What new work in the repository can start from, once read. */
  bases: readonly WorktreeBaseOption[];
  shown: WorktreeBaseOption | undefined;
  /** The one that the person chose, where it is not what work starts from anyway. */
  chosen: WorktreeBaseOption | undefined;
  /** What became of the chosen one. */
  problem: string | undefined;
  choose(base: WorktreeBaseOption): void;
  /** Reads the bases again. False where the chosen one moved or went, which `problem` then says. */
  holds(): Promise<boolean>;
}

/**
 * What new work starts from: the branch that is checked out, or another that the person chooses. The bases are read as the
 * repository is chosen, and again as the person comes back to the window, because they switch branches elsewhere.
 */
export function useTaskBase(repositoryId: string | undefined, read: ((repositoryId: string) => Promise<WorktreeBaseOption[]>) | undefined): TaskBase {
  const [known, setKnown] = useState<{ repositoryId: string; bases: WorktreeBaseOption[] }>();
  const [choice, setChoice] = useState<{ repositoryId: string; base?: WorktreeBaseOption; problem?: string }>();
  useEffect(() => {
    if (!repositoryId || !read) return undefined;
    let current = true;
    // A repository whose branches cannot be read offers none. Starting work there says why.
    const again = () => void read(repositoryId).then((bases) => { if (current) setKnown({ repositoryId, bases }); }, () => undefined);
    again();
    window.addEventListener('focus', again);
    return () => {
      current = false;
      window.removeEventListener('focus', again);
    };
  }, [read, repositoryId]);
  const bases = known && known.repositoryId === repositoryId && read ? known.bases : [];
  const mine = choice && choice.repositoryId === repositoryId && read ? choice : undefined;
  const chosen = mine?.base;
  const choose = useCallback((base: WorktreeBaseOption) => {
    if (repositoryId) setChoice({ repositoryId, ...(base.current ? {} : { base }) });
  }, [repositoryId]);
  return {
    bases, chosen, problem: mine?.problem, choose,
    shown: chosen ?? bases.find((base) => base.current),
    holds: async () => {
      if (!chosen || !repositoryId || !read) return true;
      const now = await read(repositoryId);
      setKnown({ repositoryId, bases: now });
      const kept = now.find((base) => keyOf(base) === keyOf(chosen));
      if (kept?.sha === chosen.sha) return true;
      setChoice({ repositoryId, ...(kept && !kept.current ? { base: kept } : {}), problem: movedBaseWords(chosen, kept, 'start again') });
      return false;
    }
  };
}

/** The base beside the repository that it belongs to. With one branch there is nothing to choose. */
export function TaskBaseChip({ base, disabled }: { base: TaskBase; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const { bases, shown } = base;
  if (!shown || (bases.length < 2 && !base.chosen)) return null;
  return (
    <Picker label="Base branch" open={open} onOpenChange={setOpen} width="wide" align="end" search={{ placeholder: 'Find' }} tooltip="Base branch"
      groups={[{ key: 'bases', choices: bases.map((option) => ({ value: keyOf(option), label: option.displayName, chosen: keyOf(option) === keyOf(shown), ...(option.current ? { note: 'Checked out' } : {}) })) }]}
      onChoose={(key) => { const next = bases.find((option) => keyOf(option) === key); if (next) base.choose(next); }}
      trigger={<PickerControl look="chip" label={`Base branch: ${shown.displayName}`} value={shown.displayName} lead={<Icon name="branch" size={13} />} aria-expanded={open} disabled={disabled} />} />
  );
}
