import * as RadixTooltip from '@radix-ui/react-tooltip';
import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { useLayerContainer } from './layerContainer';
import { IS_MAC } from './shortcut';

const TOOLTIP_DELAY_MS = 500;

/** The submit shortcut as the platform writes it, for tooltips and composer hints. */
export const SUBMIT_SHORTCUT = IS_MAC ? '⌘↵' : 'Ctrl+Enter';
const TOOLTIP_SKIP_DELAY_MS = 300;
const SharedProvider = createContext(false);

/**
 * Lets the tooltips of the app follow each other: the first one waits, and a neighbor's shows at once. A tooltip belongs
 * to its sign alone and goes as the pointer leaves it. One that the pointer could enter waits for the pointer's next move
 * to know that it left, so it stayed after a jump to a neighbor or out of the window, and kept the neighbor's from showing.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <SharedProvider.Provider value>
    <RadixTooltip.Provider delayDuration={TOOLTIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS} disableHoverableContent>{children}</RadixTooltip.Provider>
  </SharedProvider.Provider>;
}

/** The name of a sign and its key, or why a step waits. The first one waits half a second, and moving to a neighbor shows the next at once. */
export function Tooltip({ label, shortcut, side = 'bottom', children }: {
  /** Without words it shows nothing and keeps the control, and its focus, where it is: a held step says only why it waits. */
  label: string | undefined;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactElement;
}) {
  const shared = useContext(SharedProvider);
  const [container, anchor] = useLayerContainer();
  const root = <RadixTooltip.Root>
    <RadixTooltip.Trigger asChild ref={anchor}>{children}</RadixTooltip.Trigger>
    {label === undefined ? null : (
      <RadixTooltip.Portal container={container}>
        <RadixTooltip.Content className="p-tooltip" side={side} sideOffset={4} collisionPadding={8}>
          {label}
          {shortcut ? <kbd>{shortcut}</kbd> : null}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    )}
  </RadixTooltip.Root>;
  // A tooltip rendered outside the app shell (an isolated component) still works.
  return shared ? root : <RadixTooltip.Provider delayDuration={TOOLTIP_DELAY_MS} disableHoverableContent>{root}</RadixTooltip.Provider>;
}
