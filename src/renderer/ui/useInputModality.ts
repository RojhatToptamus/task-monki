import { useEffect } from 'react';

/**
 * Marks on the document's root whether the person moves through the app by keyboard, so the halo of
 * the focus (`:root[data-input-modality='keyboard']`) shows only then, in the page and in the
 * menus and toasts beside it.
 */
export function useInputModality(): void {
  // Focus that moves because of a key is keyboard traversal — Tab, arrows in a
  // tab list, list or menu, Escape back to a trigger — while typing that moves
  // no focus leaves the modality alone.
  useEffect(() => {
    const root = document.documentElement.dataset;
    let keyed = false;
    // What a key starts has no movement (foundation.css), so the root knows it before the app answers.
    const onKeyDown = (event: KeyboardEvent) => {
      root.lastInput = 'key';
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      keyed = true;
      if (event.key === 'Tab') root.inputModality = 'keyboard';
    };
    const onFocusIn = () => {
      if (keyed) root.inputModality = 'keyboard';
    };
    const pointed = () => {
      keyed = false;
      root.inputModality = 'pointer';
    };
    const onPointerDown = () => {
      root.lastInput = 'pointer';
      pointed();
    };
    // In a menu or list the highlight follows the pointer once it moves there.
    const onPointerMove = (event: PointerEvent) => {
      if (!event.movementX && !event.movementY) return;
      if ((event.target as Element | null)?.closest?.('[role="menu"], [role="listbox"]')) pointed();
    };
    pointed();
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointermove', onPointerMove, true);
    };
  }, []);
}
