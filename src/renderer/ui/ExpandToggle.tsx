import type { KeyboardEvent } from 'react';
import { IconButton } from '../parts/IconButton';
import type { ExpandMotion } from '../parts/expandMotion';
import { shortcut } from '../parts/shortcut';

/** The expand shortcut as the platform writes it: the same chord enters and leaves. */
export const EXPAND_SHORTCUT = shortcut('F', { shift: true });

/** A dialog grows to its writing size and back on the drawer curve, its head held at its corner. */
export const DIALOG_MOTION: ExpandMotion = { duration: '--motion-slow', easing: '--ease-drawer', scale: true };

/** ⇧⌘F (Ctrl+Shift+F): expand or collapse the surface that holds focus. */
export function isExpandShortcut(event: KeyboardEvent | globalThis.KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

/**
 * The control that gives a surface the room around it and takes it back: a sign at the end of the
 * surface's head, before Close when there is one. `onToggle` is told whether to animate: a keyboard
 * press is instant.
 */
export function ExpandToggle({ expanded, onToggle, subject, labels }: {
  expanded: boolean;
  onToggle(animate: boolean): void;
  /** What expands, beside the verb ("Expand side chat"). */
  subject?: string;
  /** Its names, where Expand and Collapse already name another control in the head. */
  labels?: { expand: string; collapse: string };
}) {
  const label = expanded ? labels?.collapse ?? 'Collapse' : labels?.expand ?? 'Expand';
  return (
    <IconButton icon={expanded ? 'shrink' : 'expand'} label={subject ? `${label} ${subject}` : label} shortcut={EXPAND_SHORTCUT}
      // A pointer press animates; Enter or Space (detail 0) is a keyboard action and is instant.
      onPress={(event) => onToggle(event.detail !== 0)} />
  );
}
