import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { NameField } from './chat/NameField';

/**
 * A task's name where it stands, and the field that takes its place while the person changes it. The new name shows at once;
 * one that the host did not take gives its place back to the old one, and `rename` says why. Then the focus goes to `back`.
 */
export function useTaskName(id: string, title: string, rename: ((id: string, title: string) => Promise<unknown>) | undefined, back: RefObject<HTMLElement | null>): {
  title: string;
  /** `whole` where the name may take more lines than one. */
  field(whole: boolean): ReactNode;
  /** Absent where the task cannot be renamed. */
  onRename?: () => void;
} {
  // Each belongs to its task: the page goes on to another one while the first is still being told its name.
  const [changes, setChanges] = useState<string>();
  const [given, setGiven] = useState<{ id: string; name: string }>();
  const open = changes === id;
  const shown = given?.id === id ? given.name : title;
  const was = useRef(open);
  useEffect(() => {
    // Enter and Escape leave the focus nowhere; a press elsewhere has put it there.
    if (was.current && !open && (!document.activeElement || document.activeElement === document.body)) back.current?.focus({ preventScroll: true });
    was.current = open;
  }, [open, back]);
  const done = (next: string | undefined) => {
    setChanges(undefined);
    const name = next?.replace(/\s+/gu, ' ').trim();
    if (!rename || !name || name === shown) return;
    const now = { id, name };
    setGiven(now);
    const over = () => setGiven((current) => (current === now ? undefined : current));
    void rename(id, name).then(over, over);
  };
  return { title: shown, field: (whole) => (open ? <NameField name={shown} whole={whole} onDone={done} /> : null), ...(rename ? { onRename: () => setChanges(id) } : {}) };
}
