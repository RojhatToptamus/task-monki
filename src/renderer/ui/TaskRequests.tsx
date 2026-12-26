import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TextField } from '../parts/TextField';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Code } from '../parts/Code';
import { Composer, SendControl } from '../parts/Composer';
import { DiffSaid } from '../parts/Diff';
import { Disclosure } from '../parts/Disclosure';
import { Empty } from '../parts/Empty';
import { Icon } from '../parts/Icon';
import { FactLine, Line } from '../parts/Line';
import { Notice } from '../parts/Notice';
import { Quote } from '../parts/Quote';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { State } from '../parts/State';
import { Steps } from '../parts/steps';
import { Text } from '../parts/Text';
import type { PointedElement } from '../../shared/collab/previewMessages';
import type { RequestVerdict } from '../../shared/collab/domain';
import type { TeamRequest, TeamRequestList } from '../api/hubClient';
import { runTime } from '../model/applicationPreviewRuns';
import { personName } from '../model/formatting';
import { pointedSummary } from '../model/teamPreview';
import { requestAction, requestStatus, type RequestDelivery } from '../model/teamRequests';

const REQUEST_CHARACTERS = 4_000;
const NOTE_CHARACTERS = 1_000;

/** The page and the element pointed at, after the sign for it; the app's root page goes without saying. */
const pointedName = ({ path, selector }: Pick<PointedElement, 'path' | 'selector'>) => {
  const [first, ...rest] = path === '/' ? [selector] : [path, selector];
  return <FactLine facts={[<><Icon name="point" size={13} /> <Text role="code">{first}</Text></>, ...rest.map((name) => <Text role="code">{name}</Text>)]} />;
};

export interface TaskRequestsProps {
  list: TeamRequestList;
  /** How the driver's choice reaches the agent; absent while the task is read. */
  delivery?: RequestDelivery;
  /** Names the list where nothing above it does (the view without the agent conversation). */
  heading: boolean;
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

const TONES = { action: 'waiting', info: 'info', error: 'failed', success: 'done' } as const;

/**
 * The task's requests as this person may see them, oldest first as the hub keeps them and as the
 * driver passes them on, each read as a remark on code is: the driver decides on the waiting ones, an
 * author checks theirs once the turn that carried it ended. The page opens on the first one waiting on
 * the person. Member text is shown as written and never acted on without a person's click.
 */
export function TaskRequests(props: TaskRequestsProps) {
  const { list } = props;
  // Once, as the list first shows: the first request the person owes a step, in view.
  const [first, setFirst] = useState<string>();
  if (first === undefined && list.requests.length) setFirst(list.requests.find((request) => requestAction(request, list.driving))?.id ?? '');
  const others = list.others > 0 ? <Text role="note">{list.others === 1 ? '1 request from others' : `${list.others} requests from others`}</Text> : null;
  const requests = list.requests.length ? (
    <Stack gap="sections" list label="Requests">
      {list.requests.map((request) => <RequestRow key={request.id} request={request} shows={request.id === first} {...props} />)}
    </Stack>
  ) : list.driving ? <Empty>No requests</Empty> : null;
  const all = <Stack>{requests}{others}</Stack>;
  return props.heading && list.requests.length ? <Section title="Requests">{all}</Section> : all;
}

const showRow = (row: HTMLElement | null) => row?.scrollIntoView?.({ block: 'nearest' });

function RequestRow(props: TaskRequestsProps & { request: TeamRequest; shows: boolean }) {
  const { request, list } = props;
  const status = requestStatus(request, list.driving);
  const action = requestAction(request, list.driving);
  const pending = props.pending.has(request.id);
  const error = props.errors.get(request.id);
  const tone = status.tone === 'neutral' ? undefined : TONES[status.tone as keyof typeof TONES];
  return (
    <DiffSaid ref={props.shows ? showRow : undefined} who={{ name: request.authorName }} head={<>
      <Text role="name" lines={1}>{request.mine ? 'You' : personName(request.authorName)}</Text>
      <Text role="note">{request.authorRemoved ? 'Left the team' : runTime(new Date(request.createdAt).toISOString())}</Text>
      {/* A decision on its way says so where the state stands, its steps held. */}
      {pending ? <State tone="info">Sending…</State> : <State {...(tone ? { tone } : {})}>{status.label}</State>}
    </>}>
      <Text block tone="soft">{request.text}</Text>
      {request.context ? <Text role="note">{pointedName(request.context)}</Text> : null}
      {request.reply ? <Quote from={request.replyBy ? personName(request.replyBy) : undefined}>{request.reply}</Quote> : null}
      {action ? <RequestDecision place="row" request={request} action={action} delivery={props.delivery} pending={pending}
        onAccept={props.onAccept} onDecline={props.onDecline} onJudge={props.onJudge}>
        {(field, steps) => <>
          {field}
          <Steps>
            {[...steps].reverse()}
            {/* What the turn that carried the author's request changed. */}
            {action === 'judge' && props.onViewDiff && !field ? <Button key="diff" onPress={() => props.onViewDiff!(request)}>View diff</Button> : null}
          </Steps>
        </>}
      </RequestDecision> : null}
      <Notice>{error}</Notice>
    </DiffSaid>
  );
}

/**
 * A request's decision, on its row or in the Now panel: the driver passes a waiting one on or
 * declines it, its author confirms theirs or says it is still wrong. Declining and "still wrong"
 * take an optional reply first: the field takes the focus, then Cancel and the step itself, which
 * sends it; Escape or Cancel closes it with nothing lost and gives the focus back to the step.
 */
export function RequestDecision(props: {
  /** On a row of the list every step is a plain one: the page's one main step is the card's. */
  place: 'row' | 'card';
  /** Puts the field of a reply and the steps where the place has them. */
  children(field: ReactNode, steps: ReactNode[]): ReactNode;
  request: TeamRequest;
  action: 'decide' | 'judge';
  /** How a passed-on request reaches the agent, or why it cannot now. */
  delivery?: RequestDelivery;
  pending: boolean;
  onAccept(request: TeamRequest): void;
  onDecline(request: TeamRequest, reply: string): void;
  onJudge(request: TeamRequest, verdict: RequestVerdict, followUp: string): void;
}) {
  const { request, pending, place } = props;
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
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
  const reason = props.delivery && 'reason' in props.delivery ? props.delivery.reason : undefined;
  const lead = place === 'row' ? 'plain' : 'main';
  const close = () => {
    closed.current = true;
    setNoting(false);
  };
  const secondary = () => {
    if (!noting) return setNoting(true);
    if (deciding) props.onDecline(request, note.trim());
    else props.onJudge(request, 'STILL_WRONG', note.trim());
  };
  const own = <Button key="step" ref={step} disabled={pending} onPress={secondary}>{deciding ? 'Decline' : 'Still wrong'}</Button>;
  const steps = noting ? [
    <Button key="cancel" disabled={pending} onPress={close}>Cancel</Button>,
    own
  ] : [
    own,
    deciding
      ? <Button key="lead" look={lead} disabled={pending || !delivery} held={pending ? undefined : reason} onPress={() => props.onAccept(request)}>{delivery?.label ?? 'Send to agent'}</Button>
      : <Button key="lead" look={lead} disabled={pending} onPress={() => props.onJudge(request, 'CONFIRMED', '')}>Confirm change</Button>
  ];
  const field = noting ? (
    <TextField label={deciding ? `Reply to ${author}` : 'What is still wrong'} lines={2} value={note} maxLength={NOTE_CHARACTERS}
      placeholder={deciding ? `Reply to ${author} (optional)` : 'What is still wrong (optional)'} starts readOnly={pending} onChange={setNote}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' && !pending) { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !pending) { event.preventDefault(); secondary(); }
      }} />
  ) : null;
  return props.children(field, steps);
}

/**
 * What the person pointed at in the preview, as the page reported it: one row naming the
 * page and the element, its console errors and failed requests behind the row's disclosure.
 * Shown as text, never acted on; the next request carries it.
 */
export function PointedContext(props: { pointed: PointedElement; onDismiss(): void }) {
  const { pointed } = props;
  const [open, setOpen] = useState(false);
  const errors = pointed.consoleErrors.length;
  const failed = pointed.failedRequests.length;
  // Counted while closed; listed once open.
  const counts = open ? [] : [
    ...(errors ? [errors === 1 ? '1 console error' : `${errors} console errors`] : []),
    ...(failed ? [failed === 1 ? '1 failed request' : `${failed} failed requests`] : [])
  ];
  return (
    <Line label="Pointed at" end={<>
      {counts.length ? <Text role="note"><FactLine facts={counts} /></Text> : null}
      <IconButton copies={() => pointedSummary(pointed)} label="Copy pointed element" />
      <IconButton icon="close" label="Remove pointed element" onPress={props.onDismiss} />
    </>}>
      <Disclosure label={pointedName(pointed)} open={open} onToggle={setOpen}>
        <Stack gap="items">
          {pointed.text ? <Text role="note" block>{pointed.text}</Text> : null}
          {errors ? <Stack gap="lines">
            <Text role="note" strong>Console errors</Text>
            <Code label="Console errors">{pointed.consoleErrors.map((entry) => entry.message).join('\n')}</Code>
          </Stack> : null}
          {failed ? <Stack gap="lines">
            <Text role="note" strong>Failed requests</Text>
            <Code label="Failed requests">{pointed.failedRequests.map((entry) => `${entry.method} ${entry.url} ${entry.status || 'no response'}`).join('\n')}</Code>
          </Stack> : null}
        </Stack>
      </Disclosure>
    </Line>
  );
}

export interface RequestComposerProps {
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
 * The foot of the requests, where the field of a chat stands: a member writes a request for the
 * driver, with what they pointed at in the preview. The driver, who does not ask themself, has
 * none: what they point at goes with their next message to the agent.
 */
export function RequestComposer(props: RequestComposerProps) {
  const ready = Boolean(props.draft.trim()) && !props.sending;
  const send = () => { if (ready) props.onSend(); };
  return (
    <Composer message error={props.error} top={props.pointed ? <PointedContext pointed={props.pointed} onDismiss={props.onDismissPointed} /> : undefined}
      toolbarAction={<SendControl state={props.sending ? 'sending' : 'send'} label="Send request" disabled={!props.sending && !ready} onSend={send} />}>
      <TextField label="Request" lines={3} value={props.draft} maxLength={REQUEST_CHARACTERS} starts={props.focusOnShow} onFocus={props.onFocused}
        readOnly={props.sending} placeholder={`Ask ${props.driver ?? 'the driver'} for a change`} onChange={props.onDraftChange}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          send();
        }} />
    </Composer>
  );
}
