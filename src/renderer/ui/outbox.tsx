import { useEffect, useRef, useState } from 'react';
import { usePending } from './pending';
import { UserMessage } from './SessionTurns';

/** A message the person sent that the host has not recorded yet, or did not take (`failed`). */
export interface OutboxMessage {
  id: string;
  text: string;
  at: string;
  delivering: boolean;
  /** It joins a queue behind running work, so it stands in the queue rather than the thread. */
  queued?: boolean;
  /** What went with the words (the composer's files and references); Retry sends the same again only while the composer still holds it. */
  sentWith?: string;
  failed?: string;
}

/** What a composer's files are, as a message's `sentWith`: none, or their client ids. */
export function sentFiles(items: readonly { clientId: string }[]): string | undefined {
  return items.length ? items.map((item) => item.clientId).sort().join(' ') : undefined;
}

/**
 * What the person sends appears at once (DESIGN.md 6.5): the message stands in the thread under its
 * client id from the moment it is sent, until the host's own record with that id (`recorded`) takes
 * its place, or it failed and stays, with Retry under the same id and Edit. Where the caller cannot
 * tell its record by id, the message leaves once its delivery resolves. Delivery is the caller's.
 */
export function useOutbox(recorded?: (id: string) => boolean) {
  const [entries, setEntries] = useState<readonly OutboxMessage[]>([]);
  const deliveries = useRef(new Map<string, () => Promise<unknown>>());
  const change = (id: string, update: (entry: OutboxMessage) => OutboxMessage) =>
    setEntries((current) => current.map((entry) => (entry.id === id ? update(entry) : entry)));
  const deliver = async (id: string) => {
    const run = deliveries.current.get(id);
    if (!run) return;
    change(id, ({ failed: _failed, ...entry }) => ({ ...entry, delivering: true }));
    try {
      await run();
      if (recorded) change(id, (entry) => ({ ...entry, delivering: false }));
      else discard(id);
    } catch (caught) {
      change(id, (entry) => ({ ...entry, delivering: false, failed: caught instanceof Error ? caught.message : String(caught) }));
    }
  };
  const discard = (id: string) => {
    deliveries.current.delete(id);
    setEntries((current) => current.filter((entry) => entry.id !== id));
  };
  const shown = recorded ? entries.filter((entry) => !recorded(entry.id)) : entries;
  // Once the host holds its record the message is the host's: it does not come back when that
  // record leaves (a queued message withdrawn).
  const held = entries.length - shown.length;
  useEffect(() => {
    if (!held || !recorded) return;
    setEntries((current) => current.filter((entry) => {
      if (!recorded(entry.id)) return true;
      deliveries.current.delete(entry.id);
      return false;
    }));
  }, [held, recorded]);
  return {
    messages: shown,
    /** A delivery is under way: the composer's control waits for it. */
    sending: shown.some((entry) => entry.delivering),
    /** Shows `text` at once and delivers it under a new id; `queued`, it joins the queue behind running work. */
    send(text: string, run: (id: string) => Promise<unknown>, { queued = false, sentWith }: { queued?: boolean; sentWith?: string } = {}) {
      const id = crypto.randomUUID();
      deliveries.current.set(id, () => run(id));
      setEntries((current) => [...current,
        { id, text, at: new Date().toISOString(), delivering: true, ...(queued ? { queued } : {}), ...(sentWith ? { sentWith } : {}) }]);
      void deliver(id);
      return id;
    },
    retry: (id: string) => void deliver(id),
    discard
  };
}

/**
 * The outbox's messages in the thread: "Sending…" only once a delivery lasts, and a failed one with
 * its reason, Edit where its words may change, and Retry while the composer still holds what went
 * with them (`holding`, the composer's `sentWith` now). `from`: the name the host's record will carry,
 * so the message names its sender from its first frame, where it will stay (DESIGN.md 6.5).
 */
export function OutboxMessages({ messages, holding, from, onRetry, onEdit }: {
  messages: readonly OutboxMessage[];
  holding?: string;
  from?: string;
  onRetry(id: string): void;
  onEdit?(message: OutboxMessage): void;
}) {
  return messages.map((message) => <OutboxEntry key={message.id} message={message} from={from} retry={message.sentWith === holding ? onRetry : undefined} onEdit={onEdit} />);
}

function OutboxEntry({ message, from, retry, onEdit }: {
  message: OutboxMessage; from?: string | undefined; retry?: ((id: string) => void) | undefined; onEdit?: ((message: OutboxMessage) => void) | undefined;
}) {
  const sending = usePending(message.delivering);
  return (
    <>
      <UserMessage text={message.text} time={message.at} {...(from ? { from } : {})}
        {...(message.failed ? { status: 'Not sent' } : sending ? { status: 'Sending…' } : {})} />
      {message.failed ? (
        <div className="tm-outbox__failed">
          <p className="tm-outbox__reason">{message.failed}</p>
          {onEdit ? <button type="button" className="ghost-button button--sm" onClick={() => onEdit(message)}>Edit</button> : null}
          {retry ? <button type="button" className="ghost-button button--sm" onClick={() => retry(message.id)}>Retry</button> : null}
        </div>
      ) : null}
    </>
  );
}
