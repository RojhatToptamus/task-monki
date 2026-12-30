import { useCallback, useEffect, useState } from 'react';
import type { WorktreeBaseOption } from '../../shared/contracts';
import { baseOptions, movedBaseWords } from '../model/worktreeBase';
import { Picker, PickerControl } from '../parts/picker';
import { optionGroups } from '../parts/Select';
import { Text } from '../parts/Text';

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

/** The base after the repository that it belongs to. With one branch it only says it. */
export function TaskBaseWord({ base, disabled }: { base: TaskBase; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const { bases, shown } = base;
  if (!shown) return null;
  if (bases.length < 2 && !base.chosen) return <Text>{shown.displayName}</Text>;
  return (
    <Picker label="Base branch" open={open} onOpenChange={setOpen} width="wide" search={{ placeholder: 'Find' }} tooltip="Base branch"
      groups={optionGroups(baseOptions(bases, keyOf), keyOf(shown))}
      onChoose={(key) => { const next = bases.find((option) => keyOf(option) === key); if (next) base.choose(next); }}
      trigger={<PickerControl look="word" label={`Base branch: ${shown.displayName}`} value={shown.displayName} aria-expanded={open} disabled={disabled} />} />
  );
}
