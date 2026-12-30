import type { PreviewAddress } from '../../model/applicationPreviewRuns';
import { useNotify } from '../NotifyContext';
import type { RendererOperations } from '../../../shared/host/operations';
import { IconButton } from '../../parts/IconButton';
import { Line } from '../../parts/Line';
import { Text } from '../../parts/Text';

/**
 * Opens a serving address through the runtime, which checks it is this preview's own address.
 * A service opens at its routed host name. A host on a server and the browser development host open
 * nothing for the person, so the page opens the checked URL itself.
 */
export async function openPreviewAddress(ops: RendererOperations, preview: { taskId: string; attemptId: string; worktreeId?: string }, address?: PreviewAddress): Promise<void> {
  const result = await ops.openApplicationPreview({ ...preview, ...(address ? { service: address.service } : {}) });
  if (!result.opened) window.open(result.url, '_blank', 'noopener,noreferrer');
}

/**
 * A serving address with its two actions beside it: Open and Copy. The label is the service name
 * where the context does not already say it, otherwise the shortened host; the full URL is its title.
 */
export function PreviewAddressActions({ name, address, label, onOpen }: {
  /** The service, for the actions' accessible names. */
  name: string;
  address: PreviewAddress;
  /** What the row shows; the shortened host when omitted. */
  label?: string;
  /** Absent where the address cannot be opened from here. */
  onOpen?(address: PreviewAddress): void;
}) {
  const notify = useNotify();
  return (
    <Line>
      <Text role="code" tone="quiet" lines={1} title={address.url}>{label ?? address.text}</Text>
      {onOpen ? <IconButton icon="outside" label={`Open ${name}`} onPress={() => onOpen(address)} /> : null}
      <IconButton copies={address.url} label={`Copy address of ${name}`} onFail={() => notify('The address could not be copied.', 'error')} />
    </Line>
  );
}
