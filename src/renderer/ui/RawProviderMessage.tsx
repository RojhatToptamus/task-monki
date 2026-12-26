import { useState } from 'react';
import type { AgentProtocolMessageReference } from '../../shared/contracts';
import { useHost } from './hostContext';
import { failureMessage } from '../model/failureMessage';
import { Bone, Skeleton } from '../parts/Skeleton';
import { Notice } from '../parts/Notice';
import { Chip } from '../parts/State';
import { Disclosure } from '../parts/Disclosure';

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
    <Disclosure onOpen={() => void load()} label={`Raw provider event #${reference.sequence}`}>
      <Notice>{error}</Notice>
      <pre>{raw ?? <Skeleton><Bone size="medium" /></Skeleton>}</pre>
    </Disclosure>
  );
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
