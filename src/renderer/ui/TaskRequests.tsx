import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Crosshair, X } from 'lucide-react';
import type { PointedElement } from '../../shared/collab/previewMessages';
import type { RequestVerdict } from '../../shared/collab/domain';
import type { TeamRequest, TeamRequestList } from '../api/hubClient';
import { runTime } from '../model/applicationPreviewRuns';
import { pointedSummary } from '../model/teamPreview';
import { requestAction, requestStatus, type RequestDelivery } from '../model/teamRequests';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { CopyIconButton } from './CopyIconButton';
import { DisclosureChevron } from './DisclosureChevron';
import { ThreadRow, ThreadText } from './TeamThread';
import { SendControl } from './SendControl';
import { Tooltip } from './Tooltip';
import { personName } from '../model/formatting';

const REQUEST_CHARACTERS = 4_000;
const NOTE_CHARACTERS = 1_000;

/** The page and the element pointed at, in mono, 8px apart; the app's root page goes without saying. */
function PointedName({ pointed }: { pointed: Pick<PointedElement, 'path' | 'selector'> }) {
  return <>
    {pointed.path !== '/' ? <code>{pointed.path}</code> : null}
    <code>{pointed.selector}</code>
  </>;
}

export interface TaskRequestsProps {
  list: TeamRequestList;
  /** How the driver's choice reaches the agent; absent while the task is read. */
  delivery?: RequestDelivery;
  /** Names the list where nothing above it does (the view without the agent conversation). */
  heading: boolean;
  /** The line that says why the driver cannot pass requests on. */
  reasonId?: string;
  /** Requests with a decision or verdict on its way. */
  pending: ReadonlySet<string>;
  /** Why the last action on a request failed, by request. */
  errors: ReadonlyMap<string, string>;
  onAccept(request: TeamRequest): void;
  onDecline(request: TeamRequest, reply: string): void;
  onJudge(request: TeamRequest, verdict: RequestVerdict, followUp: string): void;
  /** What the turn that carried the author's own request changed, where the page can show it. */
  onViewDiff?(request: TeamRequest): void;
}

const TONES = { action: 'action', info: 'info', error: 'error', success: 'success' } as const;

/**
 * The task's requests as this person may see them, oldest first as the hub keeps them and as the
 * driver passes them on, each a thread row: the driver decides on the waiting ones, an
 * author checks theirs once the turn that carried it ended. The page opens on the first one waiting on
 * the person. Member text is shown as written and never acted on without a person's click.
 */
export function TaskRequests(props: TaskRequestsProps) {
  const { list } = props;
  const listRef = useRef<HTMLUListElement>(null);
  // Once, as the list first shows: the first request the person owes a step, in view.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || !list.requests.length) return;
    placed.current = true;
    listRef.current?.querySelector('.tm-thread__actions')?.closest('.tm-thread')?.scrollIntoView?.({ block: 'nearest' });
  }, [list.requests.length]);
  return (
    <section className="tm-requests" aria-label="Requests">
      {props.heading && list.requests.length ? <div className="tm-requests__head">
        <span className="tm-requests__label">Requests</span>
      </div> : null}
      {list.requests.length ? <ul ref={listRef} className="tm-threads">
        {list.requests.map((request) => <RequestRow key={request.id} request={request} {...props} />)}
      </ul> : list.driving ? <p className="tm-requests__empty">No requests</p> : null}
      {list.others > 0 ? <p className="tm-requests__others">
        {list.others === 1 ? '1 request from others' : `${list.others} requests from others`}
      </p> : null}
    </section>
  );
}

function RequestRow(props: TaskRequestsProps & { request: TeamRequest }) {
  const { request, list } = props;
  const status = requestStatus(request, list.driving);
  const action = requestAction(request, list.driving);
  const pending = props.pending.has(request.id);
  const error = props.errors.get(request.id);
  const tone = status.tone === 'neutral' ? undefined : TONES[status.tone as keyof typeof TONES];
  return (
    <ThreadRow who={request.mine ? 'You' : personName(request.authorName)} mark={request.authorName}
      time={request.authorRemoved ? 'Left the team' : runTime(new Date(request.createdAt).toISOString())}
      // A decision on its way says so where the state stands, its steps held.
      state={pending ? { text: 'Sending…', tone: 'info' } : { text: status.label, ...(tone ? { tone } : {}) }}
      busy={pending}>
      <ThreadText>{request.text}</ThreadText>
      {request.context ? <span className="tm-thread__pointed">
        <Crosshair size={13} aria-hidden="true" />
        <PointedName pointed={request.context} />
      </span> : null}
      {request.reply ? <div className="tm-thread__reply">
        {request.replyBy ? <span className="tm-thread__reply-who">{personName(request.replyBy)}</span> : null}
        <p>{request.reply}</p>
      </div> : null}
      {action ? <RequestDecision place="row" request={request} action={action} delivery={props.delivery} pending={pending}
        reasonId={props.reasonId} onAccept={props.onAccept} onDecline={props.onDecline} onJudge={props.onJudge}
        {...(action === 'judge' && props.onViewDiff ? { onViewDiff: () => props.onViewDiff!(request) } : {})} /> : null}
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
    </ThreadRow>
  );
}

/**
 * A request's decision, on its row or in the Now panel: the driver passes a waiting one on or
 * declines it, its author confirms theirs or says it is still wrong. Declining and "still wrong"
 * take an optional reply first: the field takes the focus, then Cancel and the step itself, which
 * sends it; Escape or Cancel closes it with nothing lost and gives the focus back to the step.
 */
export function RequestDecision(props: {
  place: 'row' | 'slot';
  request: TeamRequest;
  action: 'decide' | 'judge';
  /** How a passed-on request reaches the agent, or why it cannot now. */
  delivery?: RequestDelivery;
  pending: boolean;
  /** The row's reason why a request cannot be passed on, said once over the list; the panel says its own. */
  reasonId?: string;
  onAccept(request: TeamRequest): void;
  onDecline(request: TeamRequest, reply: string): void;
  onJudge(request: TeamRequest, verdict: RequestVerdict, followUp: string): void;
  /** The row's link to what the turn that carried the author's request changed, at the steps' left. */
  onViewDiff?(): void;
}) {
  const { request, pending, place } = props;
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const fieldId = useId();
  const ownReasonId = useId();
  const step = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  useLayoutEffect(() => {
    if (noting || !closed.current) return;
    closed.current = false;
    step.current?.focus();
  }, [noting]);
  const deciding = props.action === 'decide';
  const author = personName(request.authorName);
  const delivery = props.delivery && 'mode' in props.delivery ? props.delivery : undefined;
  const reason = place === 'slot' && deciding && props.delivery && 'reason' in props.delivery ? props.delivery.reason : undefined;
  const reasonId = reason ? ownReasonId : props.reasonId;
  const size = place === 'row' ? ' button--sm' : '';
  // On a row every step is secondary: the page's one primary is the Now panel's.
  const lead = place === 'row' ? 'outline-button' : 'primary-button';
  const close = () => {
    closed.current = true;
    setNoting(false);
  };
  const secondary = () => {
    if (!noting) return setNoting(true);
    if (deciding) props.onDecline(request, note.trim());
    else props.onJudge(request, 'STILL_WRONG', note.trim());
  };
  const own = (
    <button key="step" ref={step} type="button" className={`outline-button${size}`} disabled={pending} onClick={secondary}>
      {deciding ? 'Decline' : 'Still wrong'}
    </button>
  );
  const steps = noting ? [
    <button key="cancel" type="button" className={`ghost-button${size}`} disabled={pending} onClick={close}>Cancel</button>,
    own
  ] : [
    own,
    deciding
      ? <button key="primary" type="button" className={`${lead}${size}`} disabled={pending || !delivery} aria-describedby={delivery ? undefined : reasonId}
        onClick={() => props.onAccept(request)}>{delivery?.label ?? 'Send to agent'}</button>
      : <button key="primary" type="button" className={`${lead}${size}`} disabled={pending}
        onClick={() => props.onJudge(request, 'CONFIRMED', '')}>Confirm change</button>
  ];
  const viewDiff = props.onViewDiff && !noting
    ? <button key="diff" type="button" className="tm-osection__link" onClick={props.onViewDiff}>View diff</button> : null;
  const field = noting ? <>
    <label className="tm-visually-hidden" htmlFor={fieldId}>{deciding ? `Reply to ${author}` : 'What is still wrong'}</label>
    <textarea id={fieldId} className="interaction-question__input" rows={2} value={note} maxLength={NOTE_CHARACTERS}
      placeholder={deciding ? `Reply to ${author} (optional)` : 'What is still wrong (optional)'} autoFocus readOnly={pending}
      onChange={(event) => setNote(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' && !pending) { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !pending) { event.preventDefault(); secondary(); }
      }} />
  </> : null;
  return place === 'row' ? (
    <div className="tm-thread__note interaction-question">
      {field}
      <div className="tm-thread__actions">{viewDiff}{steps}</div>
    </div>
  ) : (
    <div className="tm-slot__footer interaction-question">
      {field}
      <div className="tm-slot__actions">{steps}</div>
      {reason && !noting ? <p id={reasonId} className="tm-slot__reason">{reason}</p> : null}
    </div>
  );
}

/**
 * What the person pointed at in the preview, as the page reported it: one row naming the
 * page and the element, its console errors and failed requests behind the row's disclosure.
 * Shown as text, never acted on; the next request carries it.
 */
export function PointedContext(props: { pointed: PointedElement; onDismiss(): void }) {
  const { pointed } = props;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const errors = pointed.consoleErrors.length;
  const failed = pointed.failedRequests.length;
  return (
    <section className="tm-pointed" aria-label="Pointed at">
      <div className="tm-pointed__row">
        <button type="button" className="tm-pointed__toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
          <DisclosureChevron />
          <Crosshair size={13} aria-hidden="true" />
          <PointedName pointed={pointed} />
        </button>
        {/* Counted while closed; listed once open. */}
        {errors && !open ? <span className="tm-pointed__fact">{errors === 1 ? '1 console error' : `${errors} console errors`}</span> : null}
        {failed && !open ? <span className="tm-pointed__fact">{failed === 1 ? '1 failed request' : `${failed} failed requests`}</span> : null}
        <CopyIconButton value={() => pointedSummary(pointed)} label="Copy pointed element" size={13} />
        <Tooltip label="Remove">
          <button type="button" className="tm-iconbtn" aria-label="Remove pointed element" onClick={props.onDismiss}>
            <X size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      {open ? <div id={detailsId} className="tm-pointed__details">
        {pointed.text ? <p className="tm-pointed__text">{pointed.text}</p> : null}
        {errors ? <div className="tm-pointed__group">
          <span className="tm-pointed__label">Console errors</span>
          <pre className="tm-pointed__well"><code>{pointed.consoleErrors.map((entry) => entry.message).join('\n')}</code></pre>
        </div> : null}
        {failed ? <div className="tm-pointed__group">
          <span className="tm-pointed__label">Failed requests</span>
          <pre className="tm-pointed__well"><code>{pointed.failedRequests.map((entry) => `${entry.method} ${entry.url} ${entry.status || 'no response'}`).join('\n')}</code></pre>
        </div> : null}
      </div> : null}
    </section>
  );
}

export interface RequestComposerProps {
  /** Whether this person writes requests here: everyone but the driver, whose Agent composer carries what they point at. */
  writes: boolean;
  draft: string;
  sending: boolean;
  error?: string;
  /** What the person pointed at; the next request carries it. */
  pointed?: PointedElement;
  onDismissPointed(): void;
  onDraftChange(text: string): void;
  onSend(): void;
  /** Request a change brought the person here: the field takes the focus as it shows. */
  focusOnShow?: boolean;
  onFocused?(): void;
  /** Who the request goes to, as the field names them; absent while no one drives. */
  driver?: string;
}

/**
 * The foot of the requests, where the task page's composer sits: a member writes a request
 * for the driver, with what they pointed at in the preview. The driver, who does not ask
 * themself, has none: what they point at goes with their next message to the agent.
 */
export function RequestComposer(props: RequestComposerProps) {
  const fieldId = useId();
  if (!props.writes) return null;
  const pointed = props.pointed ? <PointedContext pointed={props.pointed} onDismiss={props.onDismissPointed} /> : null;
  const body = <form className="tm-agent-session__composer" aria-busy={props.sending}
    onSubmit={(event) => { event.preventDefault(); if (props.draft.trim() && !props.sending) props.onSend(); }}>
    <AttachmentComposerShell toolbarAction={
      <SendControl state={props.sending ? 'sending' : 'send'} label="Send request" disabled={!props.sending && !props.draft.trim()} />}>
      <label className="tm-visually-hidden" htmlFor={fieldId}>Request</label>
      <textarea id={fieldId} className="tm-composer__input" rows={3} value={props.draft} maxLength={REQUEST_CHARACTERS}
        autoFocus={props.focusOnShow} onFocus={props.onFocused}
        readOnly={props.sending} placeholder={`Ask ${props.driver ?? 'the driver'} for a change`}
        onChange={(event) => props.onDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} />
      {pointed}
    </AttachmentComposerShell>
  </form>;
  return (
    <div className="tm-agent-session__dock">
      <div className="tm-agent-session__footer">
        {body}
        {props.error ? <p className="tm-error" role="alert">{props.error}</p> : null}
      </div>
    </div>
  );
}
