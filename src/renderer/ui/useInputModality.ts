import { useEffect, useState } from 'react';

export type InputModality = 'keyboard' | 'pointer';

/**
 * Whether the person is moving through the app by keyboard, mirrored on the document so the
 * keyboard halo (`[data-input-modality='keyboard']`) shows only then.
 */
export function useInputModality(): InputModality {
  const [inputModality, setInputModality] = useState<InputModality>('pointer');
  // Keyboard modality is a property of the whole document: menus and popovers
  // portal outside the shell, and the first Tab after launch targets <body>.
  // Focus that moves because of a key is keyboard traversal — Tab, arrows in a
  // tab list, list or menu, Escape back to a trigger — while typing that moves
  // no focus leaves the modality alone.
  useEffect(() => {
    let keyed = false;
    // What a key starts has no movement (foundation.css), so the root knows it before the app answers.
    const last = (input: 'key' | 'pointer') => { document.documentElement.dataset.lastInput = input; };
    const onKeyDown = (event: KeyboardEvent) => {
      last('key');
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      keyed = true;
      if (event.key === 'Tab') setInputModality('keyboard');
    };
    const onFocusIn = () => {
      if (keyed) setInputModality('keyboard');
    };
    const onPointerDown = () => {
      last('pointer');
      keyed = false;
      setInputModality('pointer');
    };
    // In a menu or list the highlight follows the pointer once it moves there.
    const onPointerMove = (event: PointerEvent) => {
      if (!event.movementX && !event.movementY) return;
      if ((event.target as Element | null)?.closest?.('[role="menu"], [role="listbox"]')) {
        keyed = false;
        setInputModality('pointer');
      }
    };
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
  useEffect(() => {
    document.documentElement.dataset.inputModality = inputModality;
  }, [inputModality]);
  return inputModality;
}
