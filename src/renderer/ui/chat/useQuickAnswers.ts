import { useEffect, useEffectEvent, type RefObject } from 'react';
import { pieces } from '../../parts/piece';
import { IS_MAC, shortcut } from '../../parts/shortcut';

const QUICK_KEYS = 9;

/** The keys of the answer at this place, for the first nine. */
export const quickKeys = (index: number): string | undefined => (index < QUICK_KEYS ? shortcut(String(index + 1)) : undefined);

/** Answers what asks at the field with its number: the one of the chat that the person is in, where two chats stand side by side. */
export function useQuickAnswers(ask: RefObject<HTMLElement | null>, count: number, onAnswer: (index: number) => void): void {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const index = Number(event.key) - 1;
    if (!(IS_MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey || !(index >= 0 && index < Math.min(count, QUICK_KEYS))) return;
    if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
    const chat = ask.current?.closest(pieces('chat'));
    if (chat && document.activeElement !== document.body && !chat.contains(document.activeElement)) return;
    event.preventDefault();
    onAnswer(index);
  });
  const answers = count > 0;
  useEffect(() => {
    if (!answers) return undefined;
    const listen = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, [answers]);
}
