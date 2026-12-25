import { useId, useRef } from 'react';
import { AgentRows, agentRowId, useOpenRow, type ThisComputerAgents } from './AgentsSettings';
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresenceProps } from './presence';

/**
 * This computer's agents over the page that needs one, with that agent's row open: a sign-in or a
 * download is one click from there, and what the person typed stays under it.
 */
export function AgentsDialog({ local, runtimeId, onClose }: {
  local: ThisComputerAgents;
  runtimeId?: string | undefined;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const rows = useOpenRow(runtimeId ? agentRowId(runtimeId) : undefined);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, busy: false, onClose });
  return (
    <div ref={dialogRef} tabIndex={-1} {...presence} className="tm-modal tm-modal--top" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="tm-modal__scrim" onClick={onClose} />
      <div className="tm-modal__panel tm-agents-dialog">
        <h2 id={titleId}>Connect an agent</h2>
        <AgentRows local={local} rows={rows} />
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
