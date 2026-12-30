import { Fragment } from 'react';
import type {
  AgentReviewGateProjection,
  ClientTextExcerpt,
  GitSnapshotRecord,
  RunRecord
} from '../../shared/contracts';
import { effectiveReviewFindings, type EffectiveReviewFinding } from '../../shared/agentReviewFindings';
import type { ReviewActivityViewModel } from '../model/reviewActivity';
import { FINDING_LEVELS } from '../model/findings';
import { formatTaskActivityTimestamp } from './TaskActivityPanel';
import { reviewedCode, type ReviewedCode } from '../model/reviewedCode';
import type { Tone } from '../model/viewTypes';
import { useClock } from './chat/useClock';
import { inkOf } from './ink';
import { Button } from '../parts/Button';
import { Notice } from '../parts/Notice';
import { State } from '../parts/State';
import { Code } from '../parts/Code';
import { Section } from '../parts/Section';
import { Line } from '../parts/Line';
import { Quote } from '../parts/Quote';
import { Stack } from '../parts/Stack';
import { Steps } from '../parts/steps';
import { Text } from '../parts/Text';
import { Disclosure } from '../parts/Disclosure';

export type ReviewActionPauseReason =
  | 'review-starting'
  | 'review-running'
  | 'implementation-running'
  | 'delivery-running';

export function ReviewPanel({
  reviewGate,
  reviewRun,
  gitSnapshot,
  reviewedSnapshot,
  reviewActivity,
  actionBusy,
  reviewPending,
  textExcerpt,
  loadedReviewOutput,
  reviewOutputLoading = false,
  reviewOutputError,
  onLoadReviewOutput = () => undefined,
  onStopReview,
  showVerdict = true,
  failure,
  reviewerName = 'Reviewer',
  onOpenReview,
  away
}: {
  reviewGate: AgentReviewGateProjection;
  reviewRun?: RunRecord;
  gitSnapshot?: GitSnapshotRecord;
  /** The Git snapshot the review read, so the card says whether uncommitted changes came with its commit. */
  reviewedSnapshot?: GitSnapshotRecord;
  reviewActivity?: ReviewActivityViewModel;
  actionBusy: boolean;
  reviewPending: boolean;
  textExcerpt?: ClientTextExcerpt;
  loadedReviewOutput?: string;
  reviewOutputLoading?: boolean;
  reviewOutputError?: string;
  onLoadReviewOutput?(): void;
  /** The driver stops a running review; a teammate reads it. */
  onStopReview?(reviewRunId: string): void;
  /** False when the Now panel already states this verdict as the task's step. */
  showVerdict?: boolean;
  /** Why the review failed, in plain words. */
  failure?: string;
  /** The reviewing runtime's name, so its summary is never read as Task Monki's verdict. */
  reviewerName?: string;
  /** Opens the Review, where the findings sit on the code. */
  onOpenReview?(): void;
  /**
   * Said in place of a running review's live state while its runner is away: the review is
   * as last read, with no motion, time or Stop.
   */
  away?: string;
}) {
  const effectiveStatus = reviewPending ? 'RUNNING' : reviewGate.status;
  const ui = reviewGateUi(effectiveStatus);
  // What the review read, recorded when it started; one not yet run, or just requested, reads the worktree as it is now.
  const code = reviewPending || effectiveStatus === 'NOT_RUN'
    ? reviewedCode(undefined, gitSnapshot)
    : reviewedCode(reviewGate.reviewedHeadSha, reviewedSnapshot);
  if (effectiveStatus === 'RUNNING') {
    const held = actionBusy ? 'Review action is in progress.' : reviewPending ? 'Review is starting.' : reviewRun ? undefined : 'No running review is available.';
    return (
      <Section title="Agent review" steps={away ? <Text role="note">{away}</Text> : <>
        {reviewRun ? <Elapsed since={reviewRun.startedAt} /> : null}
        {onStopReview ? <Button held={held} disabled={Boolean(held)} onPress={() => { if (reviewRun) onStopReview(reviewRun.id); }}>Stop</Button> : null}
      </>}>
        {code ? <Text role="note">Reads <ReviewedCodeLabel code={code} /></Text> : null}
        <Quote from={reviewerName}><Text tone="quiet" live>{reviewActivity?.label ?? 'Reading the changes.'}</Text></Quote>
      </Section>
    );
  }
  // Where the Now panel names the failure, this section does not say it again.
  const body = effectiveStatus === 'FAILED' && !showVerdict ? undefined : reviewBody(reviewGate, reviewRun, failure);
  const findings = effectiveReviewFindings(reviewGate.result, reviewGate.findingDecisions ?? []);
  // The next step says what was found already, so one line is left: who read which code, and when.
  if (!showVerdict && effectiveStatus === 'NEEDS_CHANGES' && findings.length > 0) {
    return (
      <Section title={<>{reviewerName} reviewed {code ? <ReviewedCodeLabel code={code} /> : 'the changes'}, {formatReviewTime(reviewRun?.endedAt ?? reviewGate.updatedAt)}</>}
        steps={onOpenReview ? <Button onPress={onOpenReview}>Open review</Button> : undefined}>{null}</Section>
    );
  }
  return (
    <Section title="Agent review" steps={<>
      {showVerdict ? <State tone={inkOf(ui.tone)}>{ui.label}</State> : null}
      {onOpenReview && findings.length > 0 ? <Button onPress={onOpenReview}>Open review</Button> : null}
    </>}>
      <Stack gap="items">
        {body?.source === 'reviewer' ? <Quote from={reviewerName} lines={5}>{body.text}</Quote>
          : body ? <Text block tone="quiet">{body.text}</Text> : null}
        {effectiveStatus !== 'NOT_RUN' ? (
          // When the review ran; the gate's own time moves when it goes out of date or back.
          <Text role="note">Reviewed {code ? <><ReviewedCodeLabel code={code} />, </> : null}{formatReviewTime(reviewRun?.endedAt ?? reviewGate.updatedAt)}</Text>
        ) : code ? <Text role="note">Will review <ReviewedCodeLabel code={code} /></Text> : null}
        {findings.length > 0 ? <SeverityDistribution findings={findings} earlier={effectiveStatus === 'STALE'} />
          : (reviewRun?.finalMessage && reviewRun.finalMessage !== reviewRun.terminalReason) || loadedReviewOutput ? (
            <RawReviewOutput
              textExcerpt={textExcerpt}
              loadedReviewOutput={loadedReviewOutput}
              fallbackOutput={reviewRun?.finalMessage}
              loading={reviewOutputLoading}
              error={reviewOutputError}
              onLoad={onLoadReviewOutput}
            />
          ) : null}
      </Stack>
    </Section>
  );
}

function RawReviewOutput({
  textExcerpt,
  loadedReviewOutput,
  fallbackOutput,
  loading,
  error,
  onLoad
}: {
  textExcerpt?: ClientTextExcerpt;
  loadedReviewOutput?: string;
  fallbackOutput?: string;
  loading: boolean;
  error?: string;
  onLoad(): void;
}) {
  return (
    <Disclosure label={textExcerpt && loadedReviewOutput === undefined ? 'Raw review output excerpt' : 'Raw review output'}>
      <Code>{loadedReviewOutput ?? fallbackOutput}</Code>
      {textExcerpt ? <>
        <Text role="note">Displayed {textExcerpt.displayedByteCount.toLocaleString()} of {textExcerpt.originalByteCount.toLocaleString()} bytes.</Text>
        {textExcerpt.availableContent.kind === 'BOUNDED_ARTIFACT' && loadedReviewOutput === undefined
          ? <Steps><Button state={{ busy: loading, pending: loading }} onPress={onLoad}>Show all of it</Button></Steps>
          : textExcerpt.availableContent.kind === 'NOT_AVAILABLE' ? <Text role="note">The rest was not kept.</Text> : null}
        <Notice>{error}</Notice>
      </> : null}
    </Disclosure>
  );
}

/** The commit in mono, then the uncommitted changes in words when they came with it. */
function ReviewedCodeLabel({ code }: { code: ReviewedCode }) {
  if (!code.head) return <>uncommitted changes</>;
  return <><Text role="code">{code.head}</Text>{code.uncommitted ? ' and uncommitted changes' : null}</>;
}

/**
 * The open findings by severity ("1 major, 2 minor"), then how many were
 * dismissed. Earlier findings carry no tone.
 */
function SeverityDistribution({ findings, earlier }: { findings: EffectiveReviewFinding[]; earlier: boolean }) {
  const open = findings.filter((finding) => finding.state === 'OPEN');
  const closed = findings.length - open.length;
  const counts = FINDING_LEVELS.map((level) => ({
    ...level,
    count: open.filter((finding) => finding.severity === level.severity).length
  })).filter((level) => level.count > 0);
  return (
    <Line wraps>
      <Text>
        {earlier ? 'Earlier: ' : null}
        {counts.length === 0 ? 'No open findings' : counts.map((level, index) => (
          <Fragment key={level.severity}>{index > 0 ? ', ' : null}<Text tone={earlier ? 'quiet' : level.severity === 'BLOCKER' || level.severity === 'MAJOR' ? 'failed' : 'quiet'}>{level.count} {level.label.toLowerCase()}</Text></Fragment>
        ))}
      </Text>
      {closed > 0 ? <Text role="note">{closed} closed</Text> : null}
    </Line>
  );
}

function Elapsed({ since }: { since: string }) {
  return <Text role="note">{useClock(since)}</Text>;
}

/** The same absolute time the History beside it uses. */
export function formatReviewTime(value: string | undefined): string {
  return value ? formatTaskActivityTimestamp(value).label : 'at an unknown time';
}

function reviewGateUi(
  status: AgentReviewGateProjection['status']
): {
  label: string;
  tone: Tone;
} {
  switch (status) {
    case 'RUNNING':
      return { label: 'Reviewing', tone: 'info' };
    case 'PASSED':
      return { label: 'Passed', tone: 'success' };
    case 'NEEDS_CHANGES':
      return { label: 'Needs changes', tone: 'action' };
    case 'INCONCLUSIVE':
      return { label: 'Inconclusive', tone: 'action' };
    case 'FAILED':
      return { label: 'Failed', tone: 'error' };
    case 'CANCELED':
      return { label: 'Stopped', tone: 'action' };
    // A stale review has one state word; its old verdict is context in the body.
    case 'STALE':
      return { label: 'Needs re-review', tone: 'neutral' };
    case 'NOT_RUN':
      return { label: 'Not run', tone: 'neutral' };
  }
}

/** What the review said: the reviewer's own words when it gave them, else Task Monki's account. */
function reviewBody(
  reviewGate: AgentReviewGateProjection,
  reviewRun?: RunRecord,
  failure?: string
): { text: string; source: 'reviewer' | 'task-monki' } | undefined {
  const own = (text: string | undefined) => (text ? { text, source: 'task-monki' as const } : undefined);
  if (reviewGate.status === 'STALE') {
    const verdict = reviewGate.result?.verdict;
    const earlier =
      verdict === 'PASSED' ? 'passed'
        : verdict === 'NEEDS_CHANGES' ? 'asked for changes'
          : verdict === 'INCONCLUSIVE' ? 'was inconclusive'
            : undefined;
    return own(earlier
      ? `The code changed since this review, which ${earlier}.`
      : 'The code changed since this review.');
  }
  if (reviewRun?.status === 'INTERRUPTED') return own('The review was stopped.');
  if (reviewGate.summary && reviewGate.status !== 'FAILED') {
    return { text: reviewGate.summary, source: 'reviewer' };
  }
  switch (reviewGate.status) {
    case 'NOT_RUN':
    case 'NEEDS_CHANGES':
      return undefined;
    case 'PASSED':
      return own('No issues that must be fixed.');
    case 'INCONCLUSIVE':
      return own('The review finished without a clear verdict.');
    case 'FAILED':
      return own(failure ?? 'The review did not complete.');
    case 'CANCELED':
      return own('It stopped before it had a result.');
    case 'RUNNING':
      return own('Reading the changes.');
  }
}
