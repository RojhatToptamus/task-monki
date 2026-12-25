export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent);

/** A shortcut as this computer writes it: "⇧⌘B" on a Mac, "Ctrl+Shift+B" elsewhere. */
export function shortcut(key: string, options: { shift?: true } = {}): string {
  return IS_MAC ? `${options.shift ? '⇧' : ''}⌘${key}` : `Ctrl+${options.shift ? 'Shift+' : ''}${key}`;
}
