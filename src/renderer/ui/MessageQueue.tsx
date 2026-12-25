import { Pencil, Play, RotateCcw, X } from 'lucide-react';
import { Tooltip } from './Tooltip';
import { useAction } from './useAction';

interface QueuedMessage {
  id: string;
  text: string;
  detail?: string;
  held?: boolean;
  /** False where the person may withdraw the message but not change its words. */
  editable?: boolean;
  /** False where the person may withdraw the message but not send it: another person's. */
  sendable?: boolean;
  /** Who wrote it, where that is someone else. */
  author?: string;
  /** Task Monki's words for another person's message it does not read: muted, never set as theirs. */
  withheld?: boolean;
  /** A change to this message that waits for the runner, as the hub keeps it: it holds the message's controls. */
  waiting?: string;
  /** Kept by the hub for the runner, which has not taken it; nothing here changes it. */
  kept?: boolean;
  /** Why the message never reached the agent: it stays, with its words, until sent again, edited or removed. */
  error?: string;
  /** Sent a moment ago and not yet recorded: nothing on its row acts on it yet. */
  sending?: boolean;
}

export function MessageQueue({ items, editingId, disabled = false, continueDisabledReason, onContinue, onEdit, onRemove, onRestore, onDismiss }: {
  items: QueuedMessage[];
  editingId?: string;
  disabled?: boolean;
  continueDisabledReason?: string;
  /** Resolves once the message is sent, so its row's control holds its press until then. */
  onContinue?(id: string): void | Promise<void>;
  onEdit?(id: string): void;
  /** Absent where a queued message cannot be withdrawn. Resolves once it is. */
  onRemove?(id: string): void | Promise<void>;
  /** Puts a kept message that was not sent back in the composer. */
  onRestore?(id: string): void;
  onDismiss?(id: string): void;
}) {
  // One row's step at a time; the composer says why one failed.
  const row = useAction();
  if (!items.length) return null;
  const run = (step: string, work: () => void | Promise<void>) => () => void row.run(async () => { await work(); }, step);
  const pressed = (step: string) => row.state(step).busy || undefined;
  const failed = items.filter((item) => item.error).length;
  const kept = items.filter((item) => item.kept && !item.error).length;
  // A message whose change waits for the runner is waiting too, whatever it was before.
  const changing = items.filter((item) => !item.kept && item.waiting).length;
  const queued = items.filter((item) => !item.kept && !item.waiting && !item.held).length;
  const held = items.filter((item) => !item.kept && !item.waiting && !item.error && item.held).length;
  const waiting = kept + changing;
  const toGo = items.length - failed;
  const mixed = [queued, held, waiting, failed].filter(Boolean).length > 1;
  const title = toGo ? `${toGo} ${queued === toGo ? 'queued' : 'pending'}` : `${failed} not sent`;
  const hint = mixed
    ? [queued && `${queued} queued`, held && `${held} paused`, waiting && `${waiting} waiting for the runner`, failed && `${failed} not sent`].filter(Boolean).join(', ')
    : queued ? 'Sends after this response'
      : held ? (onContinue && items.some((item) => item.sendable !== false) ? 'Paused until you continue' : 'Paused')
        : waiting ? (changing ? 'Waiting for the runner' : 'Sends when the runner is back') : undefined;
  // A slot any row uses is kept on every row, so the actions line up down the list.
  const continueSlot = Boolean(onContinue) && items.some((item) => item.held && !item.kept && item.sendable !== false);
  const editSlot = (Boolean(onEdit) && items.some((item) => !item.kept && item.editable !== false)) || (Boolean(onRestore) && items.some((item) => item.kept && item.error));
  const removeSlot = (Boolean(onRemove) && items.some((item) => !item.kept)) || (Boolean(onDismiss) && items.some((item) => item.kept && item.error));
  const slot = <span className="tm-iconbtn tm-queue__slot" aria-hidden="true" />;
  return <div className="tm-queue">
    <div className="tm-queue__head">
      <span className="tm-queue__title">{title}</span>
      {hint ? <span className="tm-queue__hint">{hint}</span> : null}
    </div>
    <ol aria-label="Pending messages">{items.map((item, index) => {
      const locked = disabled || Boolean(item.waiting) || Boolean(item.sending);
      const state = item.error ? undefined : item.waiting ?? (mixed ? (item.kept ? 'Waiting for the runner' : item.held ? 'Paused' : undefined) : undefined);
      const meta = item.error ?? item.author ?? item.detail;
      const failedKept = item.kept && Boolean(item.error);
      return <li key={item.id} className="tm-queue__item" aria-current={editingId === item.id ? true : undefined}>
        <span className="tm-queue__order" aria-hidden="true">{index + 1}</span>
        <span className="tm-queue__message">
          <span className={`tm-queue__text${item.withheld ? ' tm-queue__text--withheld' : ''}`} title={item.text}>{item.text}</span>
          {meta ? <span className={`tm-queue__hint tm-queue__text${item.error ? ' tm-queue__error' : ''}`} title={meta}>{meta}</span> : null}
        </span>
        {state ? <span className="tm-queue__hint">{state}</span> : null}
        {item.held && !item.kept && item.sendable !== false && onContinue ? <button type="button" className="tm-iconbtn" aria-label={`${item.error ? 'Retry' : 'Continue'} message ${index + 1}`}
          disabled={!pressed(`continue:${item.id}`) && (locked || Boolean(continueDisabledReason))} aria-busy={pressed(`continue:${item.id}`)}
          title={continueDisabledReason ?? (item.error ? 'Send this message again' : 'Continue with this message')} onClick={run(`continue:${item.id}`, () => onContinue(item.id))}>
          {item.error ? <RotateCcw size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
        </button> : continueSlot ? slot : null}
        {failedKept && onRestore ? <Tooltip label="Edit message"><button type="button" className="tm-iconbtn" aria-label={`Edit message ${index + 1}`} disabled={disabled} onClick={() => onRestore(item.id)}>
          <Pencil size={13} aria-hidden="true" />
        </button></Tooltip>
          : onEdit && !item.kept && item.editable !== false ? <Tooltip label="Edit message"><button type="button" className="tm-iconbtn" aria-label={`Edit message ${index + 1}`} disabled={locked} onClick={() => onEdit(item.id)}>
            <Pencil size={13} aria-hidden="true" />
          </button></Tooltip> : editSlot ? slot : null}
        {failedKept && onDismiss ? <Tooltip label="Dismiss"><button type="button" className="tm-iconbtn" aria-label={`Dismiss message ${index + 1}`} onClick={() => onDismiss(item.id)}>
          <X size={13} aria-hidden="true" />
        </button></Tooltip>
          : !item.kept && onRemove ? <Tooltip label="Remove message"><button type="button" className="tm-iconbtn" aria-label={`Remove message ${index + 1}`}
            disabled={!pressed(`remove:${item.id}`) && locked} aria-busy={pressed(`remove:${item.id}`)} onClick={run(`remove:${item.id}`, () => onRemove(item.id))}>
            <X size={13} aria-hidden="true" />
          </button></Tooltip> : removeSlot ? slot : null}
      </li>;
    })}</ol>
  </div>;
}
