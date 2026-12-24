import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, MoreHorizontal, Play, RotateCcw } from 'lucide-react';
import { CopyIconButton } from './CopyIconButton';
import type {
  AgentItemRecord, AgentPlanRevisionRecord, InteractionRequestRecord, RunRecord, TaskAttachmentRecord, TaskInstruction
} from '../../shared/contracts';
import type { AttachmentContent } from '../../shared/attachments';
import { formatElapsed, isActiveRunStatus, planMarker, sessionTurn, turnOutcomeLabel, workedMs, type PersonWait, type SessionTurn } from '../model/agentSession';
import type { RunFailureBannerViewModel } from '../model/taskView';
import { NO_LIVE_OUTPUT, type LiveOutput } from '../model/liveOutput';
import { ActionMenu } from './ActionMenu';
import { ActivitySteps } from './ActivitySteps';
import { Avatar } from './Avatar';
import { StoredAttachmentChip } from './AttachmentChip';
import { Message, MessageContent, MessageMeta, MessageTime } from './Message';
import { MessageMarkdown } from './MessageMarkdown';
import { PlanCard } from './Plan';
import { ReviewAnswers, ReviewRequestCard } from './ReviewRound';
import { UserInputSummary } from './UserInputSummary';
import { ReportedQuote } from './ReportedQuote';
import { personName } from '../model/formatting';
import type { ConnectionBilling } from '../../shared/connections';
import { runBilling } from '../model/connections';
import { useBilledTo } from './billingReader';
import { StatusGlyph } from './StatusBadge';
import { usePending } from './pending';

/** The open task's streamed words not yet read (`useHostTask`), which its live turns show. */
export const LiveOutputContext = createContext<LiveOutput>(NO_LIVE_OUTPUT);

/**
 * Projects each run into a turn. Task detail arrives as a fresh snapshot on
 * every refresh, so finished turns are reused by record revision; only the
 * live turn is re-projected while output streams, with the words streamed since
 * the last read (`LiveOutputContext`). Callers pass the runs of one
 * conversation; `prompt` opens the earliest non-review turn when no authored
 * message does, and `openedFrom` names the issue it starts from when there is
 * no prompt.
 */
export function useSessionTurns(input: {
  runs: RunRecord[];
  items: AgentItemRecord[];
  instructions: TaskInstruction[];
  plans: AgentPlanRevisionRecord[];
  interactions: InteractionRequestRecord[];
  cwd?: string;
  prompt?: string;
  /** Who wrote `prompt`, where that is another person. */
  promptFrom?: string;
  openedFrom?: string;
  /** Who asked for each turn, by run, where a person did through a hub (`runStarters`). */
  startedBy?: ReadonlyMap<string, string>;
  /** The turns read as one row each: another person's unshared ones. */
  summaryRunIds?: ReadonlySet<string>;
}): SessionTurn[] {
  const { runs, items, instructions, plans, interactions, cwd, prompt, promptFrom, openedFrom, startedBy, summaryRunIds } = input;
  const cache = useRef(new Map<string, { fingerprint: string; turn: SessionTurn }>());
  const live = useContext(LiveOutputContext);
  return useMemo(() => {
    const ordered = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    // The task's opening turn: a continued or retried one is never it, though it is the oldest a
    // page of the task's runs holds.
    const opening = ordered.find((item) => item.mode !== 'REVIEW');
    const first = opening && opening.mode !== 'FOLLOW_UP' && opening.mode !== 'RETRY' ? opening : undefined;
    const itemsByRun = groupByRun(items);
    const instructionsByRun = groupByRun(instructions);
    const plansByRun = groupByRun(plans);
    const interactionsByRun = groupByRun(interactions);
    const next = new Map<string, { fingerprint: string; turn: SessionTurn }>();
    const turns = ordered.map((turnRun) => {
      const runItems = itemsByRun.get(turnRun.id) ?? [];
      const runInstructions = instructionsByRun.get(turnRun.id) ?? [];
      const runPlans = plansByRun.get(turnRun.id) ?? [];
      const runInteractions = interactionsByRun.get(turnRun.id) ?? [];
      const turnPrompt = turnRun === first ? prompt : undefined;
      const turnOpenedFrom = turnRun === first ? openedFrom : undefined;
      const fingerprint = isActiveRunStatus(turnRun.status) ? '' : [
        // The worktree is recorded after the turn ends; what reads that record (its change card) needs the run as it is now.
        turnRun.status, turnRun.endedAt, turnRun.lastEventAt, turnRun.eventCount, turnRun.finalMessage, turnRun.terminalReason, turnRun.afterGitSnapshotId,
        turnPrompt, promptFrom, turnOpenedFrom, cwd, startedBy?.get(turnRun.id), summaryRunIds?.has(turnRun.id),
        ...runItems.map((record) => `${record.id}@${record.updatedAt}`),
        ...runInstructions.map((record) => `${record.id}@${record.updatedAt}`),
        ...runInteractions.map((record) => `${record.id}@${record.status}@${record.respondedAt}@${record.resolvedAt}`),
        ...runPlans.map((record) => `${record.id}@${record.revision}`)
      ].join('\u0000');
      const cached = cache.current.get(turnRun.id);
      const turn = fingerprint && cached?.fingerprint === fingerprint ? cached.turn
        : sessionTurn(turnRun, runItems, runInstructions, {
          prompt: turnPrompt, ...(turnPrompt !== undefined && promptFrom ? { promptFrom } : {}), openedFrom: turnOpenedFrom, cwd, plans: runPlans, interactions: runInteractions,
          ...(startedBy?.get(turnRun.id) ? { startedBy: startedBy.get(turnRun.id) } : {}),
          ...(summaryRunIds?.has(turnRun.id) ? { summary: true } : {}),
          ...(!fingerprint && live.has(turnRun.id) ? { live: live.get(turnRun.id) } : {})
        });
      if (fingerprint) next.set(turnRun.id, { fingerprint, turn });
      return turn;
    });
    cache.current = next;
    return turns;
  }, [prompt, promptFrom, openedFrom, runs, items, instructions, plans, interactions, cwd, startedBy, summaryRunIds, live]);
}

function groupByRun<T extends { runId?: string }>(records: T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const record of records) {
    if (!record.runId) continue;
    const list = grouped.get(record.runId);
    if (list) list.push(record);
    else grouped.set(record.runId, [record]);
  }
  return grouped;
}

type ReadAttachment = (id: string) => Promise<AttachmentContent>;

/** One run as the person sees it: the opener, the agent's messages and steps, then the outcome. */
export function Turn({ turn, billedBefore, clip = 0, still = false, failure, sourceName, capture, onReadArtifact, onShowDebug, attachments = [], onReadAttachment }: {
  turn: SessionTurn;
  /** Whom the turn before this one billed: the account is named again only where it changes. */
  billedBefore?: ConnectionBilling;
  clip?: number;
  /** Under way as last read, but not known to be now (its runner is offline): shown without motion. */
  still?: boolean;
  failure?: RunFailureBannerViewModel;
  /** Who recorded the run's own reason, so it is quoted under that name. */
  sourceName?: string;
  capture?: ReactNode;
  onReadArtifact?: (id: string) => Promise<string>;
  onShowDebug?(): void;
  attachments?: TaskAttachmentRecord[];
  onReadAttachment?: ReadAttachment;
}) {
  const billedTo = useBilledTo();
  if (turn.summary) return <TurnRow turn={turn} from={turn.summary.from} changes={capture} billedBefore={billedBefore} />;
  const entries = clip ? turn.entries.slice(clip) : turn.entries;
  const live = turn.state === 'active';
  // Whom the turn billed, on the message that started it, where that changed.
  const billed = billedTo(runBilling(turn.run), billedBefore);
  return <div className="tm-turn">
    {turn.opener && !clip ? turn.opener.kind === 'prompt'
      ? turn.opener.reviewRequest
        ? <ReviewRequestCard request={turn.opener.reviewRequest} time={turn.opener.at} />
        : <UserMessage text={turn.opener.text} time={turn.opener.at} from={turn.opener.from} billedTo={billed} attachments={attachments} onReadAttachment={onReadAttachment} />
      : <Message from="user" className="tm-message--action">
        <span className="tm-message__action">{turn.opener.label === 'Retried'
          ? <RotateCcw size={13} aria-hidden="true" />
          : <Play size={13} aria-hidden="true" />}{turn.opener.label}</span>
        <MessageMeta>{turn.opener.from ? <span>{personName(turn.opener.from)}</span> : null}{billed ? <span className="tm-turn__billed">{billed}</span> : null}<MessageTime value={turn.opener.at} /></MessageMeta>
      </Message> : null}
    {entries.map((entry, index) => {
      if (entry.kind === 'message') return entry.author === 'You'
        ? <UserMessage key={entry.key} text={entry.text} time={entry.at} status={entry.status} from={entry.from} />
        : <Message key={entry.key} from="agent" label="Agent response"><MessageContent>
          {entry.text ? <MessageMarkdown text={entry.text} /> : null}
          {entry.answers && turn.opener?.kind === 'prompt' && turn.opener.reviewRequest
            ? <ReviewAnswers request={turn.opener.reviewRequest} answers={entry.answers} /> : null}
        </MessageContent></Message>;
      if (entry.kind === 'interaction') return <UserInputSummary key={entry.key} interaction={entry.interaction} />;
      if (entry.kind === 'steps') return <ActivitySteps key={entry.key} steps={entry.steps} live={live && index === entries.length - 1} still={still} />;
      return <PlanCard key={entry.key} steps={entry.plan.steps} marker={planMarker(turn.run, entry.plan)} live={live} />;
    })}
    {failure ? <div className="tm-turn__notice" data-status={failure.status}>
      <CircleAlert size={16} aria-hidden="true" />
      <div><strong>{failure.title}</strong>{failure.detail ? <p>{failure.detail}</p> : null}
        {failure.reportedReason ? <ReportedQuote className="tm-turn__reported" source={sourceName ?? 'Agent'}>{failure.reportedReason}</ReportedQuote> : null}</div>
    </div> : null}
    {capture ? <div className="tm-turn__changes">{capture}</div> : null}
    {live ? null : <TurnFooter turn={turn} noticeShown={Boolean(failure)} onReadArtifact={onReadArtifact} onShowDebug={onShowDebug} />}
  </div>;
}

/**
 * Another person's unshared turn as one row: who started it, led by their mark, how it
 * ended, how many files it changed and when. Nothing it said is read here, so nothing opens.
 */
function TurnRow({ turn, from, changes, billedBefore }: { turn: SessionTurn; from?: string; changes?: ReactNode; billedBefore?: ConnectionBilling }) {
  const end = turn.run.endedAt ?? (turn.state === 'active' ? undefined : turn.run.lastEventAt);
  // A turn under way says so once, in the conversation's working line.
  const outcome = turn.state === 'active' ? undefined : turnOutcomeLabel(turn);
  const billed = useBilledTo()(runBilling(turn.run), billedBefore);
  return <div className="tm-turn tm-turn--row tm-turn--summary" role="group" aria-label={from ? `Turn by ${personName(from)}` : 'Turn'}>
    {from ? <><Avatar name={personName(from)} /><span className="tm-turn__who">{personName(from)}</span></> : null}
    {outcome ? <span className="tm-turn__outcome" data-state={turn.state}>{outcome}</span> : null}
    {billed ? <span className="tm-turn__billed">{billed}</span> : null}
    {changes}
    <MessageTime value={end ?? turn.run.startedAt} />
  </div>;
}

export function UserMessage({ text, time, status, from, billedTo: billed, attachments, onReadAttachment }: {
  text: string; time: string; status?: string; attachments?: TaskAttachmentRecord[]; onReadAttachment?: ReadAttachment;
  /** Whose words these are, when not this profile's own user's. */
  from?: string;
  /** Whom the turn this message started billed, where that changed. */
  billedTo?: string;
}) {
  return <Message from="user" label={from ? `Message from ${personName(from)}` : 'Your message'}>
    <MessageContent user><p>{text}</p></MessageContent>
    {attachments?.length ? <ul className="task-attachments" aria-label="Message attachments">
      {attachments.map((file) => <StoredAttachmentChip key={file.id} attachment={file} onRead={onReadAttachment ? () => onReadAttachment(file.id) : undefined} />)}
    </ul> : null}
    <MessageMeta className={status ? 'tm-message__meta--status' : undefined}>
      {from ? <span>{personName(from)}</span> : null}{billed ? <span className="tm-turn__billed">{billed}</span> : null}<MessageTime value={time} />{status ? <span role="status">{status}</span> : null}
    </MessageMeta>
  </Message>;
}

function TurnFooter({ turn, noticeShown, onReadArtifact, onShowDebug }: {
  turn: SessionTurn;
  /** The notice above already names how the run ended; only a duration adds to it. */
  noticeShown: boolean;
  onReadArtifact?: (id: string) => Promise<string>;
  onShowDebug?(): void;
}) {
  const [prompt, setPrompt] = useState<{ open: boolean; text?: string; error?: string }>({ open: false });
  const end = turn.run.endedAt ?? turn.run.lastEventAt;
  const outcome = noticeShown && (turn.durationMs ?? 0) < 1000 ? undefined : turnOutcomeLabel(turn);
  const promptArtifactId = turn.run.promptArtifactId;
  const showPrompt = () => {
    if (prompt.open) { setPrompt((current) => ({ ...current, open: false })); return; }
    setPrompt((current) => ({ ...current, open: true, error: undefined }));
    if (prompt.text !== undefined || !onReadArtifact || !promptArtifactId) return;
    void onReadArtifact(promptArtifactId)
      .then((text) => setPrompt((current) => ({ ...current, text })))
      .catch((caught: unknown) => setPrompt((current) => ({ ...current, error: caught instanceof Error ? caught.message : String(caught) })));
  };
  const details = [
    ...(onReadArtifact && promptArtifactId ? [{ label: prompt.open ? 'Hide sent prompt' : 'View sent prompt', description: 'The exact instructions the agent received', onSelect: showPrompt }] : []),
    ...(onShowDebug ? [{ label: 'Open in Debug', description: 'Raw events and run records', onSelect: onShowDebug }] : [])
  ];
  return <>
    <div className="tm-turn__footer">
      {outcome ? <span className="tm-turn__outcome" data-state={turn.state} title={turn.state === 'completed' ? undefined : turn.run.terminalReason}>{outcome}</span> : null}
      {end ? <MessageTime value={end} /> : null}
      {turn.answer ? <CopyIconButton value={turn.answer} label="Copy response" size={13} className="tm-iconbtn tm-turn__action" /> : null}
      {details.length ? <ActionMenu className="tm-turn-menu" label="Response details" tooltip="Response details" trigger={<MoreHorizontal size={13} aria-hidden="true" />} items={details} /> : null}
    </div>
    {prompt.open ? <section className="tm-turn__prompt" aria-label="Sent prompt">
      {prompt.error ? <p role="alert">{prompt.error}</p> : prompt.text === undefined ? <p>Loading prompt…</p> : <pre>{prompt.text}</pre>}
    </section> : null}
  </>;
}

/**
 * Messages no run carries yet: still sending, delivery uncertain, or refused
 * before a run was admitted. A panel shows them after its turns.
 */
export function unattachedInstructions(instructions: readonly TaskInstruction[], runs: readonly { id: string }[]): TaskInstruction[] {
  return instructions.filter((item) =>
    !runs.some((run) => run.id === item.runId) && (item.status === 'SENDING' || item.status === 'UNCERTAIN' || (item.status === 'FAILED' && !item.runId))
  );
}

/** Those messages, each with its delivery state: "Sending…" only once the sending has lasted (DESIGN.md 6.5). */
/** `startSaid`: the working line says a held message's turn starts, so the message itself says nothing more. */
export function UnattachedMessages({ instructions, attachments, onReadAttachment, startSaid = false }: {
  instructions: readonly TaskInstruction[];
  attachments?: readonly TaskAttachmentRecord[];
  onReadAttachment?: ReadAttachment;
  startSaid?: boolean;
}) {
  return <>
    {instructions.map((item) => (
      <UnattachedMessage key={item.id} item={item} startSaid={startSaid} attachments={attachments?.filter((file) => item.attachmentIds?.includes(file.id))} onReadAttachment={onReadAttachment} />
    ))}
  </>;
}

function UnattachedMessage({ item, startSaid, attachments, onReadAttachment }: { item: TaskInstruction; startSaid: boolean; attachments?: TaskAttachmentRecord[] | undefined; onReadAttachment?: ReadAttachment | undefined }) {
  const sending = usePending(item.status === 'SENDING' && !startSaid);
  const status = item.status === 'FAILED' ? item.detail ?? 'Not sent' : item.status === 'UNCERTAIN' ? 'Delivery uncertain' : sending ? 'Sending…' : undefined;
  return <UserMessage text={item.text} time={item.createdAt} {...(item.author ? { from: item.author.displayName } : {})} {...(status ? { status } : {})}
    {...(attachments ? { attachments } : {})} onReadAttachment={onReadAttachment} />;
}

/** The one live line while an agent works: what it is doing, and for how long. */
/**
 * The line that says work runs (DESIGN.md 6.6): its step and how long the work has run, once it has
 * lasted the pending delay, so a quick turn shows none. Content replaces it at once. `waiting`: the
 * work waits on the person, with no motion; `still`: as last read, its runner away, nor time ticking.
 */
export function WorkingLine({ active, label, since, waits, tone = 'working' }: {
  active: boolean;
  label: string;
  since: string;
  waits?: readonly PersonWait[];
  tone?: 'working' | 'waiting' | 'still';
}) {
  const shown = usePending(active, { hold: false });
  if (!shown) return null;
  return (
    <div className="tm-working">
      {tone === 'waiting' ? <StatusGlyph kind="waiting" /> : null}
      <span role="status" className={tone === 'working' ? 'tm-shimmer' : undefined}>{label}</span>
      {tone === 'still' ? null : <Elapsed since={since} {...(waits ? { waits } : {})} />}
    </div>
  );
}

/** How long the work has run; time spent waiting on the person (`waits`) does not count. */
export function Elapsed({ since, waits }: { since: string; waits?: readonly PersonWait[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const worked = workedMs(since, now, waits);
  return worked !== undefined ? <span className="tm-agent-session__elapsed" aria-hidden="true">{formatElapsed(worked)}</span> : null;
}
