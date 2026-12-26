export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent);

interface With { shift?: true; alt?: true }

/** A shortcut as this computer writes it: "⇧⌘B" on a Mac, "Ctrl+Shift+B" elsewhere. */
export function shortcut(key: string, { shift, alt }: With = {}): string {
  return IS_MAC ? `${alt ? '⌥' : ''}${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${key}`;
}

const SPOKEN: Readonly<Record<string, string>> = { '⇧': 'Shift', '⌥': 'Alt', '⌘': 'Meta', '↵': 'Enter', Ctrl: 'Control', Esc: 'Escape' };

/** The same keys as a screen reader takes them: "Shift+Meta+B". */
export function spokenKeys(keys: string): string {
  return [...keys.matchAll(/[⇧⌥⌘↵]|\w+|[^\w\s+]/gu)].map(([key]) => SPOKEN[key] ?? key).join('+');
}

/** Keys that do a step: the physical key, since Option changes the letter that a Mac types. */
export interface Keys extends With { code: string; name: string }

export function keysName({ name, ...held }: Keys): string {
  return shortcut(name, held);
}

export function keysPressed(event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, keys: Keys): boolean {
  return event.code === keys.code && (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    event.shiftKey === Boolean(keys.shift) && event.altKey === Boolean(keys.alt);
}
