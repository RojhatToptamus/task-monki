import { AgentRows, agentRowId, useOpenRow, type ThisComputerAgents } from './AgentsSettings';
import { Dialog } from '../parts/Dialog';

/**
 * This computer's agents over the page that needs one, with that agent's row open: a sign-in or a
 * download is one click from there, and what the person typed stays under it.
 */
export function AgentsDialog({ local, runtimeId, onClose }: {
  local: ThisComputerAgents;
  runtimeId?: string | undefined;
  onClose(): void;
}) {
  const rows = useOpenRow(runtimeId ? agentRowId(runtimeId) : undefined);
  return <Dialog title="Connect an agent" width="wide" top close="Done" onClose={onClose}><AgentRows local={local} rows={rows} /></Dialog>;
}
