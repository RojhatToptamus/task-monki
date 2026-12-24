import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * A settings row's focus as its step changes (DESIGN.md 13): the control that started a step gives
 * up the focus when it is disabled while the step runs, or removed when the step lands. When the
 * step changes, or ends, with the focus lost to the page, the step that follows takes it: the
 * control marked `data-next-step` (a field, the primary), else the area's first control (Disconnect
 * once connected). `step` names the card's step and whether one is under way; a step the person
 * took elsewhere (the focus is somewhere else) never pulls the focus back.
 */
export function useNextStepFocus(area: RefObject<HTMLElement | null>, step: string): void {
  const shown = useRef(step);
  useLayoutEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const root = area.current;
    const next = root?.querySelector<HTMLElement>('[data-next-step]:not(:disabled)')
      ?? root?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)');
    next?.focus({ preventScroll: true });
  }, [area, step]);
}
