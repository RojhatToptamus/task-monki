import { useCallback, useState } from 'react';

/**
 * Where a floating layer (a menu, a tooltip) is drawn: inside the modal its trigger sits in, so it
 * stays above that modal and in its layer (DESIGN.md 11.2); elsewhere on the page's body. Attach
 * the returned ref to the trigger, and pass the container to the layer's portal.
 */
export function useLayerContainer(): [HTMLElement | undefined, (trigger: Element | null) => void] {
  const [container, setContainer] = useState<HTMLElement>();
  const anchor = useCallback((trigger: Element | null) => {
    // Unmounting, the layer goes with its trigger: the last container stays until then.
    if (trigger) setContainer(trigger.closest<HTMLElement>('.tm-modal') ?? undefined);
  }, []);
  return [container, anchor];
}
