import * as RadixTooltip from '@radix-ui/react-tooltip';
import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { useLayerContainer } from './layerContainer';

const TOOLTIP_DELAY_MS = 500;

/** The submit shortcut as the platform writes it, for tooltips and composer hints. */
export const SUBMIT_SHORTCUT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent) ? '⌘↵' : 'Ctrl+Enter';
const TOOLTIP_SKIP_DELAY_MS = 300;
const SharedProvider = createContext(false);

/**
 * Tooltips name icon-only controls and show shortcuts (DESIGN.md 6.5). The
 * first one waits half a second; moving to a neighbour shows the next at once.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <SharedProvider.Provider value>
    <RadixTooltip.Provider delayDuration={TOOLTIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>{children}</RadixTooltip.Provider>
  </SharedProvider.Provider>;
}

export function Tooltip({ label, shortcut, side = 'bottom', quiet = false, children }: {
  label: string;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /**
   * Shows nothing while true, keeping the control it wraps where it is: a control whose tooltip says
   * only why it waits (New task) keeps its element, and its focus, when it no longer waits.
   */
  quiet?: boolean;
  children: ReactElement;
}) {
  const shared = useContext(SharedProvider);
  const [container, anchor] = useLayerContainer();
  // Quiet, it keeps its root and trigger, so the control keeps its element, and draws nothing.
  const root = <RadixTooltip.Root>
    <RadixTooltip.Trigger asChild ref={anchor}>{children}</RadixTooltip.Trigger>
    {quiet ? null : (
      <RadixTooltip.Portal container={container}>
        <RadixTooltip.Content className="tm-tooltip" side={side} sideOffset={4} collisionPadding={8}>
          {label}
          {shortcut ? <kbd className="tm-tooltip__shortcut">{shortcut}</kbd> : null}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    )}
  </RadixTooltip.Root>;
  // A tooltip rendered outside the app shell (an isolated component) still works.
  return shared ? root : <RadixTooltip.Provider delayDuration={TOOLTIP_DELAY_MS}>{root}</RadixTooltip.Provider>;
}
