import type { ReactNode } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { usePending } from './pending';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';

/** What a composer's one control does now (DESIGN.md 6.5, one control per action). */
export type SendState = 'send' | 'sending' | 'stop' | 'stopping';

/**
 * A composer's one send and stop control: an icon in a fixed footprint whose state changes in place.
 * Sending and stopping refuse a second press and show it after the pending delay; the accessible
 * name always says what a press does now. `label` names the send ("Send", "Queue", "Retry"), `icon`
 * replaces the arrow where the send is not a message (Retry, Continue). It submits its form, or calls
 * `onSend` where the composer is not one.
 */
export function SendControl({ state, label, icon, disabled = false, describedBy, onSend, onStop }: {
  state: SendState;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  describedBy?: string | undefined;
  onSend?(): void;
  onStop?(): void;
}) {
  const stop = state === 'stop' || state === 'stopping';
  const held = state === 'sending' || state === 'stopping';
  const pending = usePending(held);
  const name = state === 'stopping' ? 'Stopping' : stop ? 'Stop' : label;
  return (
    <Tooltip label={state === 'stop' ? 'Stop the response' : name} {...(stop ? {} : { shortcut: SUBMIT_SHORTCUT })} side="top">
      <button
        type={stop || onSend ? 'button' : 'submit'}
        className="primary-button tm-send"
        data-state={state}
        aria-label={name}
        aria-busy={pending || undefined}
        aria-disabled={held || undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={(event) => {
          if (held) event.preventDefault();
          else if (state === 'stop') onStop?.();
          else onSend?.();
        }}
      >
        <span className="tm-send__icon" data-shown={!stop}>{icon ?? <ArrowUp size={16} aria-hidden="true" />}</span>
        <span className="tm-send__icon" data-shown={stop}><Square size={13} aria-hidden="true" /></span>
      </button>
    </Tooltip>
  );
}
