import { useState } from 'react';
import type { AgentProtocolMessageReference } from '../../shared/contracts';
import { DisclosureChevron } from './DisclosureChevron';
import { useHost } from './hostContext';
import { failureMessage } from './ErrorDetail';
import { Bone, Skeleton } from './Skeleton';
import { Notice } from './Notice';
import { Chip } from './StatusBadge';

export function RawProviderMessage({
  taskId,
  reference
}: {
  /** The task whose record names the message, which a runner checks before it reads it out. */
  taskId: string | undefined;
  reference?: AgentProtocolMessageReference;
}) {
  const { ops } = useHost();
  const [raw, setRaw] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  if (!reference || !taskId) {
    return <Chip tone="neutral" label="Journaled provider response" />;
  }

  const load = async () => {
    if (raw || loading) {
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const record = await ops.readProtocolMessage({ taskId, reference });
      setRaw(prettyJson(record.raw));
    } catch (caught) {
      setError(failureMessage(caught, 'Could not read provider event.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <details className="raw-provider-event" onToggle={(event) => {
      if (event.currentTarget.open) {
        void load();
      }
    }}>
      <summary>
        <DisclosureChevron /><span>Raw provider event #{reference.sequence}</span>
      </summary>
      <Notice>{error}</Notice>
      <pre>{raw ?? <Skeleton><Bone size="medium" /></Skeleton>}</pre>
    </details>
  );
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
