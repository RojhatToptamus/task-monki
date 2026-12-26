import { useCallback, useLayoutEffect, useRef, type RefCallback, type RefObject } from 'react';

/** The controls that can be a surface's next step: the reference each of them takes, and the first one on the page that can be used. */
export function useNextSteps(): [RefCallback<HTMLElement>, () => HTMLElement | undefined] {
  const steps = useRef(new Set<HTMLElement>());
  const mark = useCallback((control: HTMLElement | null) => {
    if (control) steps.current.add(control);
    return () => { if (control) steps.current.delete(control); };
  }, []);
  const first = useCallback(() => [...steps.current].filter((control) => !control.matches(':disabled'))
    .sort((left, right) => (left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0], []);
  return [mark, first];
}

/**
 * A settings row's focus as its step changes (DESIGN.md 13): the control that started a step gives
 * up the focus when it is disabled while the step runs, or removed when the step lands. When the
 * step changes, or ends, with the focus lost to the page, the step that follows takes it: the
 * control that has the reference this returns (a field, the main step), else the area's first control
 * (Disconnect once connected). `step` names the card's step and whether one is under way; a step the
 * person took elsewhere (the focus is somewhere else) never pulls the focus back.
 */
export function useNextStepFocus(area: RefObject<HTMLElement | null>, step: string): RefCallback<HTMLElement> {
  const shown = useRef(step);
  const [mark, first] = useNextSteps();
  useLayoutEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const next = first() ?? area.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)');
    next?.focus({ preventScroll: true });
  }, [area, step, first]);
  return mark;
}
