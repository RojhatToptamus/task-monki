import type { MouseEvent } from 'react';
import { Icon } from './Icon';
import { usePending } from './pending';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';

/** What a composer's one control does now (DESIGN.md 6.5, one control per action). */
export type SendState = 'send' | 'sending' | 'stop' | 'stopping';

/**
 * The one send and stop control of every message field: an arrow or a square in a fixed place, whose
 * state changes where it stands. Sending and stopping refuse a second press and show it after the
 * pending delay; its name always says what a press does now. It submits its form, or calls `onSend`
 * where the field is not in one.
 */
export function SendControl({ state, label, disabled = false, describedBy, shortcut = SUBMIT_SHORTCUT, stopShortcut, onSend, onStop }: {
  state: SendState;
  label: string;
  disabled?: boolean;
  describedBy?: string | undefined;
  shortcut?: string;
  stopShortcut?: string;
  onSend?(event: MouseEvent): void;
  onStop?(): void;
}) {
  const stop = state === 'stop' || state === 'stopping';
  const held = state === 'sending' || state === 'stopping';
  const pending = usePending(held);
  const name = state === 'stopping' ? 'Stopping' : stop ? 'Stop' : label;
  const keys = stop ? stopShortcut : shortcut;
  return (
    <Tooltip label={name} {...(keys ? { shortcut: keys } : {})} side="top">
      <button type={stop || onSend ? 'button' : 'submit'} className="tm-send" data-stops={stop} aria-label={name} aria-busy={pending || undefined}
        aria-disabled={held || disabled || undefined} aria-describedby={describedBy}
        onClick={(event) => {
          if (held || disabled) event.preventDefault();
          else if (state === 'stop') onStop?.();
          else onSend?.(event);
        }}>
        <Icon name="send" />
        <span className="tm-send__stop" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
