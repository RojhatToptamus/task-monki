import { useId, useRef, useState, type ReactNode } from 'react';
import type {
  AgentCommandApprovalRequest,
  AgentInteractionDecision,
  AgentUserInputRequest,
  InteractionRequestRecord
} from '../../shared/contracts';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import type { TaskAttachmentRecord } from '../../shared/attachments';
import type { RemoteWorkSnapshot } from '../../shared/remoteWork';
import type { RemoteSourceView } from '../model/remoteWork';
import type { Tone } from '../model/viewTypes';
import { displayApprovalCommand, isWithinWorktree } from '../model/approvalCommand';
import { inboxInteractionDecisions } from '../model/inboxDecisions';
import { formatAttachmentBytes } from '../model/taskAttachmentDraft';
import { ActionMenu } from './ActionMenu';
import { useClampOverflow } from './useClampOverflow';
import { ReportedQuote } from './ReportedQuote';
import { MessageMarkdown } from './MessageMarkdown';
import { BusyButton, ActionButton, ActionError, useAction, type ActionState } from './useAction';
import { Bone } from './Skeleton';
import { displayPlatformText } from '../../shared/remoteWork';
import { abbreviateHomePath } from '../model/repositories';

/**
 * The Overview's one raised element: what the task needs now. Every owner —
 * an agent request, the checkout, recovery, running work, PR Status, finishing,
 * setup, or how a closed task ended — renders inside it, so the next step is
 * always in the same place (overviewDecision.ts orders them). Everything else
 * on the Overview is a flat section.
 */
export function DecisionSlot({ children }: { children: ReactNode }) {
  return (
    <section className="tm-slot" aria-label="Current step">
      {children}
    </section>
  );
}

export interface SlotAction {
  label: string;
  onClick(): void;
  disabled?: boolean;
  /** Why the action is unavailable, shown beside it and tied with aria-describedby. */
  reason?: string;
  /** What follows the open action, said where a reason is: one the hub keeps sends when its runner is back. */
  note?: string;
  /** A glyph before the label, for a step whose object has one (the wheel); each place sizes it. */
  icon?: LucideIcon;
  /** The label while the step is under way, sharing the label's cell so the button keeps its width. */
  busyLabel?: string;
  /** The label of the step that may take its place, once what decides it is read. */
  otherLabels?: readonly string[];
  /** The line kept for a reason not known yet; `kept` once it is known, so nothing below moves. */
  reasonLine?: 'reading' | 'kept';
  /** Its control, while it runs and after it failed; another control's run holds it only where they conflict. */
  state?: ActionState;
}

export interface SlotFact {
  text: string;
  /** Only an unresolved fact takes a tone; the rest stay muted. */
  tone?: Tone;
}

/** The facts the step turns on, as plain words: the Now panel's one treatment for every owner. */
export function SlotFacts({ facts, label, live }: { facts: readonly SlotFact[]; label?: string; live?: boolean }) {
  return (
    <ul className="tm-facts" aria-label={label} aria-live={live ? 'polite' : undefined}>
      {facts.map((fact) => (
        <li key={fact.text} className={`tm-facts__item${fact.tone ? ` tm-facts__item--${fact.tone}` : ''}`}>{fact.text}</li>
      ))}
    </ul>
  );
}

/** Headline, explanation and actions for an owner that has no surface of its own. */
export function SlotContent({
  headline,
  facts = [],
  detail,
  meta,
  reported,
  primary,
  secondary = [],
  liveFacts = false,
  children
}: {
  headline: string;
  /** What the step turns on, in the finishing panel's treatment. */
  facts?: readonly SlotFact[];
  /** The facts change without the step's doing (the wheel moved to someone else): read them out. */
  liveFacts?: boolean;
  detail?: ReactNode;
  /** A quiet trailing fact, such as when the step happened. */
  meta?: string;
  /**
   * Provider text, attributed so it never reads as Task Monki's verdict. Without
   * a source, the headline already names the agent and the text is its quotation.
   */
  reported?: { source?: string; text: string };
  primary?: SlotAction;
  secondary?: SlotAction[];
  children?: ReactNode;
}) {
  return (
    <>
      {/* The title and what it turns on read as one group; the rest of the panel stands apart from it. */}
      <div className="tm-slot__head">
        {/* Focusable by the page, for a step that moves the reader here with nothing to press. */}
        <h3 className="tm-slot__headline" tabIndex={-1}>{headline}</h3>
        {facts.length > 0 ? <SlotFacts facts={facts} live={liveFacts} /> : null}
        {detail ? <p className="tm-slot__detail">{detail}</p> : null}
        {meta ? <p className="tm-slot__meta">{meta}</p> : null}
      </div>
      {reported?.source ? (
        <ReportedQuote source={reported.source}>{reported.text}</ReportedQuote>
      ) : reported ? (
        <blockquote className="tm-slot__quote">{reported.text}</blockquote>
      ) : null}
      {children}
      <SlotActions primary={primary} secondary={secondary} />
    </>
  );
}

export function SlotActions({
  primary,
  secondary = [],
  overrides = [],
  quiet = false,
  reasonIds
}: {
  primary?: SlotAction;
  secondary?: SlotAction[];
  /** Overrides, such as Mark done anyway: always under More, with their reasons inline. */
  overrides?: SlotAction[];
  /** Outside the decision slot nothing competes with its primary. */
  quiet?: boolean;
  /** The ids' prefix for the reasons stated, so a control elsewhere can point at one: `${prefix}-0` is the first. */
  reasonIds?: string;
}) {
  const generated = useId();
  const reasonPrefix = reasonIds ?? generated;
  if (!primary && secondary.length === 0 && overrides.length === 0) {
    return null;
  }
  const all = [
    ...(primary ? [{ action: primary, primary: true }] : []),
    ...secondary.map((action) => ({ action, primary: false }))
  ];
  // Three actions fit beside each other; past that, the first two stay and the
  // rest wait under More with their reasons inline, as overrides always do.
  const actions = all.length > 3 ? all.slice(0, 2) : all;
  const overflow = [...(all.length > 3 ? all.slice(2).map(({ action }) => action) : []), ...overrides];
  // One sentence per distinct reason: two actions paused for the same cause
  // share it instead of repeating it under each button. An open action's note
  // stands where its reason would.
  const said = (action: SlotAction) => (action.disabled && !action.state?.busy ? action.reason : action.note);
  const reasons = [...new Set(actions.flatMap(({ action }) => said(action) ?? []))];
  const kept = actions.flatMap(({ action }) => action.reasonLine ?? []).slice(reasons.length);
  const reasonId = (reason: string | undefined) =>
    reason && reasons.includes(reason) ? `${reasonPrefix}-${reasons.indexOf(reason)}` : undefined;
  // A step's failure stands under the actions, the ones under More too, until it runs again.
  const errors = [...actions.map(({ action }) => action), ...overflow].flatMap((action) => action.state?.error ?? []);
  return (
    <div className="tm-slot__footer">
      <div className="tm-slot__actions">
        {actions.map(({ action, primary: isPrimary }) => (
          <BusyButton
            key={action.label}
            className={isPrimary && !quiet ? 'primary-button' : 'outline-button'}
            state={action.state}
            label={action.label}
            busyLabel={action.busyLabel}
            otherLabels={action.otherLabels}
            icon={action.icon ? <action.icon size={16} aria-hidden="true" /> : null}
            disabled={action.disabled}
            aria-describedby={reasonId(said(action))}
            onClick={action.onClick}
          />
        ))}
        {overflow.length > 0 ? (
          <ActionMenu
            className="tm-slot-more"
            label="More actions"
            tooltip="More actions"
            side="bottom"
            align="start"
            trigger={<MoreHorizontal size={16} aria-hidden="true" />}
            items={overflow.map((action) => ({
              label: action.label,
              disabled: action.disabled,
              disabledReason: action.reason,
              onSelect: action.onClick
            }))}
          />
        ) : null}
      </div>
      {reasons.map((reason) => (
        <p key={reason} id={reasonId(reason)} className="tm-slot__reason">
          {reason}
        </p>
      ))}
      {kept.map((line, index) => <p key={index} className="tm-slot__reason" aria-hidden="true">{line === 'reading' ? <Bone size="long" /> : '\u00a0'}</p>)}
      {errors.map((error) => <ActionError key={error.message} error={error} />)}
    </div>
  );
}

/**
 * A pending agent request. A plain command is answerable here exactly as in the
 * Inbox (the same decision model, the same order as the Agent tab); anything
 * else is answered in the conversation, where the full request is shown.
 */
export function InteractionDecision({
  interaction,
  worktreePath,
  agentName = 'The agent',
  onRespond,
  onOpenConversation
}: {
  interaction: InteractionRequestRecord;
  worktreePath?: string;
  /** The runtime's name, so the request reads as the agent's own. */
  agentName?: string;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onOpenConversation(): void;
}) {
  // One answer at a time; a failure stays under the choices for another try.
  const answer = useAction<'deny' | 'approve'>();
  const subjectId = useId();
  const inline = inboxInteractionDecisions(interaction);
  const responding = interaction.status === 'RESPONDING';
  // A command is shown whatever happens next, so a warning is never about
  // something the user cannot see; the directory is named when it is outside
  // the task worktree.
  const command =
    interaction.type === 'COMMAND_APPROVAL'
      ? (interaction.request as AgentCommandApprovalRequest)
      : undefined;
  const subject = inline.subject ?? displayApprovalCommand(command?.command);
  const outsideDirectory =
    command?.cwd && !isWithinWorktree(command.cwd, worktreePath) ? command.cwd : undefined;

  return (
    <DecisionSlot>
      <div className="tm-slot__head">
        {/* Focusable by the page, as every owner's title is, for a step that moves the reader here. */}
        <h3 className="tm-slot__headline" tabIndex={-1}>{interactionHeadline(interaction, agentName)}</h3>
        {subject ? (
          <code id={subjectId} className="tm-slot__subject">
            {subject}
          </code>
        ) : null}
        {outsideDirectory ? (
          <p className="tm-slot__reported">
            <span>Runs in</span> <code className="tm-slot__code" title={outsideDirectory}>{abbreviateHomePath(outsideDirectory)}</code>
          </p>
        ) : null}
        {responding ? (
          <p className="tm-slot__detail">Answered. Waiting for the agent to confirm.</p>
        ) : (
          interaction.policyWarnings.map((warning) => (
            <p key={warning} className="tm-slot__detail tm-slot__detail--warning">
              {warning}
            </p>
          ))
        )}
      </div>
      {responding ? null : (
        <div className="tm-slot__actions">
          {inline.deny ? (
            <ActionButton action={answer} step="deny" className="outline-button" label={inline.deny.label}
              disabled={Boolean(answer.running)} aria-describedby={subject ? subjectId : undefined}
              onRun={() => onRespond(interaction, inline.deny!.decision)} />
          ) : null}
          {inline.approve ? (
            <ActionButton action={answer} step="approve" className="primary-button" label={inline.approve.label}
              disabled={Boolean(answer.running)} aria-describedby={subject ? subjectId : undefined}
              onRun={() => onRespond(interaction, inline.approve!.decision)} />
          ) : null}
          <button
            type="button"
            className={inline.approve ? 'outline-button' : 'primary-button'}
            onClick={onOpenConversation}
          >
            {inline.approve
              ? 'Open conversation'
              : interaction.type === 'USER_INPUT'
                ? 'Answer in conversation'
                : 'Review in conversation'}
          </button>
        </div>
      )}
      {responding ? null : <ActionError error={answer.error} />}
    </DecisionSlot>
  );
}

export function interactionHeadline(interaction: InteractionRequestRecord, agent: string): string {
  switch (interaction.type) {
    case 'COMMAND_APPROVAL':
      return `${agent} wants to run a command`;
    case 'FILE_CHANGE_APPROVAL':
      return `${agent} wants to change files`;
    case 'PERMISSION_APPROVAL':
      return `${agent} asks for more access`;
    case 'USER_INPUT': {
      const count = (interaction.request as AgentUserInputRequest).questions?.length ?? 0;
      return count > 1 ? `${agent} asked ${count} questions` : `${agent} asked a question`;
    }
    case 'MCP_ELICITATION':
      return 'A tool needs your input';
    case 'DYNAMIC_TOOL':
      return `${agent} called a tool Task Monki does not have`;
  }
}

/**
 * An Overview section: one header style. The story's sections are flat; the
 * record's are `inset`, recessed onto the panel ground so each reads as a group
 * without competing with the Now panel.
 */
export function OverviewSection({
  title,
  aside,
  inset = false,
  className = '',
  children
}: {
  title: ReactNode;
  aside?: ReactNode;
  inset?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`tm-osection${inset ? ' tm-osection--inset' : ''} ${className}`.trim()}>
      <div className="tm-osection__head">
        <h3 className="tm-osection__title">
          {title}
        </h3>
        {aside ? <div className="tm-osection__aside">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** One fact of a record, in its `tm-props` list: the name, then the value. `lines`: the height kept for a value not known at first. */
export function PropRow({ label, value, lines }: { label: ReactNode; value: ReactNode; lines?: 2 }) {
  return (
    <div className="tm-props__row" data-lines={lines}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** The request as written: prose first, collapsed past a few lines. */
export function OverviewRequest({
  prompt,
  attachments,
  source,
  sourceTitle,
  snapshot,
  linked = true
}: {
  prompt: string;
  attachments: TaskAttachmentRecord[];
  /** The issue or pull request the task was opened from: its link, then its text as captured. */
  source?: RemoteSourceView;
  /** Its title, only when the task's own title differs. */
  sourceTitle?: string;
  snapshot?: RemoteWorkSnapshot;
  /** False where another surface already links the source. */
  linked?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const body = useRef<HTMLParagraphElement>(null);
  const quote = useRef<HTMLQuoteElement>(null);
  const quoted = source ? snapshot?.body.trim() : undefined;
  const overflowing = useClampOverflow(body, expanded, prompt);
  const quoteOverflowing = useClampOverflow(quote, expanded, quoted);
  const long = overflowing || quoteOverflowing || expanded;
  // Expanding works in place, so its control sits under the text it opens, not in the head with links to other tabs.
  const toggle = long ? (
    <button
      type="button"
      className="tm-orequest__more"
      aria-expanded={expanded}
      aria-controls={bodyId}
      onClick={() => setExpanded((value) => !value)}
    >
      {expanded ? 'Show less' : 'Show full request'}
    </button>
  ) : null;
  return (
    <OverviewSection title="Request">
      {source && linked ? (
        <p className="tm-orequest__source">
          <a href={source.url} target="_blank" rel="noreferrer">{source.reference}</a>
          {sourceTitle ? <span>{sourceTitle}</span> : null}
        </p>
      ) : null}
      {/* The platform's text, quoted and attributed: other people wrote it. */}
      {quoted ? (
        <figure className={`tm-oresult__report tm-orequest__quote${expanded ? ' tm-orequest__quote--expanded' : ''}`}>
          <figcaption>{snapshot?.author ?? source?.providerName}</figcaption>
          {/* Written for the platform, which renders it: markdown here too, its HTML read as the words it shows. */}
          <blockquote ref={quote} id={source && !prompt ? bodyId : undefined}><MessageMarkdown text={displayPlatformText(quoted)} /></blockquote>
        </figure>
      ) : null}
      {prompt ? (
        <p
          ref={body}
          id={bodyId}
          className={`tm-orequest__prompt${expanded ? '' : ' tm-orequest__prompt--clamped'}`}
        >
          {prompt}
        </p>
      ) : null}
      {toggle}
      {attachments.length > 0 ? (
        <ul className="tm-orequest__attachments" aria-label="Task attachments">
          {attachments.map((attachment) => (
            <li key={attachment.id}>
              <span title={attachment.displayName}>{attachment.displayName}</span>
              <span className="tm-orequest__attachment-meta">
                <span>{attachment.kind === 'image' ? 'Image' : 'Text'}</span>
                <span>{formatAttachmentBytes(attachment.byteCount)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </OverviewSection>
  );
}
