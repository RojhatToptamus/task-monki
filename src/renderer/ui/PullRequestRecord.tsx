import { useState } from 'react';
import { remoteProviderName, remoteWorkLabel, remoteWorkNoun, type PullRequestCheckLog } from '../../shared/contracts';
import { discussionAuthor, discussionSummary, type DiscussionView } from '../model/pullRequestFeedback';
import type { PullRequestRecordCheckRow, PullRequestRecordView, RecordTone } from '../model/pullRequestRecord';
import { PullRequestStateIcon } from './PullRequestIcon';
import { Code } from '../parts/Code';
import { Fact, Facts } from '../parts/Facts';
import { Section } from '../parts/Section';
import { Icon } from '../parts/Icon';
import { IconButton } from '../parts/IconButton';
import { Line } from '../parts/Line';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { ActionError } from '../parts/Notice';
import { Row } from '../parts/Row';
import { CodeSkeleton, Skeleton } from '../parts/Skeleton';
import { Stack } from '../parts/Stack';
import { StatusGlyph } from '../parts/State';
import { Text, type TextTone } from '../parts/Text';
import { useAction, type ActionState } from '../parts/useAction';

/**
 * When the pull request was last read, and the control that reads it again.
 * While it waits, the control says why.
 */
export function PullRequestRefresh({ updated, failed, reason, disabled, state, noun, onRefresh }: {
  updated?: string;
  /** Why the page's own read failed: the reading shown is older. */
  failed?: string;
  /** Why it waits, said by the control itself. */
  reason?: string;
  disabled?: boolean;
  /** Its own read while it runs: pressed, with no reason of its own; the card says a failure. */
  state?: ActionState;
  noun: string;
  onRefresh(): void;
}) {
  const held = disabled && !state?.busy;
  return <>
    {failed ? <Text role="note" tone="failed" title={failed}>Not updated</Text> : updated ? <Text role="note">{updated}</Text> : null}
    <IconButton icon="again" label={`Refresh ${noun}`} busy={Boolean(state?.busy)} held={held ? failed ?? reason : undefined} disabled={held} onPress={onRefresh} />
  </>;
}

/** The ink of a gate's word: only what is failed, waits for the person, or is done takes a tone. */
const INKS: Partial<Record<RecordTone, TextTone>> = { error: 'failed', action: 'waiting', success: 'done', working: 'info' };
const Word = ({ tone, children }: { tone?: RecordTone; children: string }) => <Text tone={tone && INKS[tone]}>{children}</Text>;

/**
 * The task's pull request in its record: where it goes, and each gate a merge
 * waits on, from Task Monki's evidence for its current head. It sits beside
 * the step that the card asks for and asks nothing itself.
 */
export function PullRequestRecord({ view, refresh, updated, onOpenThreads, onAskAgain, askHeld }: {
  view: PullRequestRecordView;
  refresh?: { updated?: string; failed?: string; disabled: boolean; reason?: string; state?: ActionState; onRefresh(): void };
  /** When it was last read, for someone who cannot read it again here. */
  updated?: string;
  /** Opens the discussions where they are read and answered. */
  onOpenThreads(): void;
  /** Asks a reviewer to review again, as beside their name on the platform; rejects with its reason. */
  onAskAgain?(reviewer: string): Promise<void>;
  /** Why asking again waits, such as the task's runner being offline: it keeps its place, held. */
  askHeld?: string;
}) {
  const [checksOpen, setChecksOpen] = useState(false);
  const ask = useAction();
  const noun = remoteWorkNoun(view.provider, 'PULL_REQUEST');
  const rows = view.checks?.rows ?? [];
  return (
    <Section title={remoteWorkLabel(view.provider, 'PULL_REQUEST')}
      steps={refresh ? <PullRequestRefresh {...refresh} noun={noun} /> : updated ? <Text role="note">{updated}</Text> : undefined}>
      <ActionError error={refresh?.state?.error} />
      <List>
        <Row sign={<PullRequestStateIcon state={view.state} />} name={<><Text tone="quiet">{view.label}</Text> <Text>{view.title}</Text></>}
          {...(view.url ? { href: view.url, label: `${[view.label, view.title].filter(Boolean).join(' ')}, ${view.state}, opens on ${remoteProviderName(view.provider)}` } : {})}
          note={view.head || view.base ? <Line>
            {view.head ? <Text role="code" tone="quiet" lines={1} title={view.head}>{view.head}</Text> : null}
            {view.base ? <Text role="code" tone="quiet">{view.head ? `→ ${view.base}` : view.base}</Text> : null}
          </Line> : undefined} />
      </List>
      <Facts wraps>
        {view.checks ? (
          <Fact label="Checks">{rows.length > 0
            ? <Link opens={checksOpen} onPress={() => setChecksOpen(!checksOpen)}><Word tone={view.checks.tone}>{view.checks.summary}</Word></Link>
            : <Word tone={view.checks.tone}>{view.checks.summary}</Word>}</Fact>
        ) : null}
      </Facts>
      {rows.length > 0 && checksOpen ? <List label="Checks">{rows.map((check) => <CheckRow key={checkRowKey(check)} check={check} />)}</List> : null}
      <Facts wraps>
        {view.reviewers.length > 0 ? (
          <Fact label="Reviews"><Stack gap="lines">
            <Stack gap="lines" list>
              {view.reviewers.map((reviewer) => (
                <Line key={reviewer.name}>
                  <Text>{reviewer.name}</Text>
                  <Word tone={reviewer.tone}>{reviewer.word}</Word>
                  {/* A person who reviewed can be asked again; one already asked, or an app, cannot. */}
                  {onAskAgain && !reviewer.waiting && !reviewer.bot ? (
                    <IconButton icon="again" label={`Ask ${reviewer.name} to review again`} busy={ask.state(reviewer.name).busy} held={askHeld} disabled={Boolean(ask.running) && !ask.state(reviewer.name).busy} onPress={() => void ask.run(() => onAskAgain(reviewer.name), reviewer.name)} />
                  ) : null}
                </Line>
              ))}
            </Stack>
            <ActionError error={ask.error} />
          </Stack></Fact>
        ) : view.review ? <Fact label="Review"><Word tone={view.review.tone}>{view.review.word}</Word></Fact> : null}
        {view.threads ? (
          <Fact label="Threads">{view.threads.unresolved > 0
            ? <Link onPress={onOpenThreads}>{view.threads.word}</Link> : view.threads.word}</Fact>
        ) : null}
        {view.merge ? <Fact label="Merge"><Word tone={view.merge.tone}>{view.merge.word}</Word></Fact> : null}
      </Facts>
    </Section>
  );
}

/** A check's mark: done, failed, running, or nothing asked. */
const CHECKS: Record<PullRequestRecordCheckRow['status'], { word: string; sign?: 'verified' | 'blocked' | 'working' }> = {
  passed: { word: 'Passed', sign: 'verified' },
  failed: { word: 'Failed', sign: 'blocked' },
  pending: { word: 'Pending', sign: 'working' },
  canceled: { word: 'Canceled' },
  skipped: { word: 'Skipped' }
};
const signOf = (check: PullRequestRecordCheckRow) => {
  const { sign } = CHECKS[check.status];
  return sign ? <StatusGlyph kind={sign} /> : <Icon name="skipped" size={13} />;
};
const nameOf = (check: PullRequestRecordCheckRow) => <Text title={check.workflow ? `${check.workflow}: ${check.name}` : check.name}>{check.name}</Text>;
const pageOf = (check: PullRequestRecordCheckRow) => (check.link ? { steps: <IconButton icon="outside" label={`Open ${check.name}`} href={check.link} /> } : {});
/** Two checks can share a name across workflows. */
const checkRowKey = (check: PullRequestRecordCheckRow) => `${check.name}-${check.workflow ?? ''}-${check.link ?? ''}`;

/** One check: its mark, its name, its state in words, how long it ran, and the platform's page for it. In a list the mark carries the tone. */
function CheckRow({ check }: { check: PullRequestRecordCheckRow }) {
  return <Row name={nameOf(check)} {...pageOf(check)}
    end={<>{check.duration ? <Text role="note">{check.duration}</Text> : null}<Text role="note">{CHECKS[check.status].word}</Text></>} sign={signOf(check)} />;
}

/**
 * The checks a failed step is about, each with the end of its log on request. One alone is named by the step already:
 * the shortest way from a red check to what failed. The log is read from the
 * platform when first opened, once per head.
 */
export function FailingChecks({ rows, logs, onLoadLogs }: {
  rows: PullRequestRecordCheckRow[];
  logs?: { status: 'loading' | 'ready' | 'error'; logs: PullRequestCheckLog[] };
  onLoadLogs(): void;
}) {
  const [open, setOpen] = useState<string>();
  const shown = rows.slice(0, 3);
  return <>
    <List label="Failed checks">
      {shown.map((check) => {
        const key = checkKey(check);
        // A log is the check's by its page when it has one.
        const log = logs?.logs.find((candidate) => (candidate.link ?? candidate.name) === key);
        return (
          <Row key={checkRowKey(check)} {...(rows.length > 1 ? { sign: signOf(check), name: nameOf(check) } : { name: 'Its log' })} label={`${check.name} log`} opens={open === key}
            {...(check.duration ? { end: check.duration } : {})} {...pageOf(check)}
            onPress={() => {
              const next = open === key ? undefined : key;
              setOpen(next);
              if (next && logs?.status !== 'ready' && logs?.status !== 'loading') onLoadLogs();
            }}>
            {/* One height whatever it holds, so nothing below moves when the log arrives. The failure is at its end. */}
            <Code fixed from="end" busy={logs?.status === 'loading'} label={log ? `End of the ${check.name} log` : undefined}>
              {logs?.status === 'loading' ? <Skeleton><CodeSkeleton /></Skeleton>
                : logs?.status === 'error' ? <Text tone="quiet">Log could not be read</Text>
                  : log ? `${log.truncated ? 'Earlier lines left out\n' : ''}${log.text}` : <Text tone="quiet">No log for this check</Text>}
            </Code>
          </Row>
        );
      })}
    </List>
    {rows.length > shown.length ? <Text role="note">{rows.length - shown.length} more failed</Text> : null}
  </>;
}

/** Comments listed under a step before the rest wait in Review. */
const ASKED_COMMENTS_SHOWN = 4;

/**
 * The comments a step asks about, each by who wrote it and where: read before
 * they go to the agent. A row opens its discussion in Review, where it is
 * answered.
 */
export function AskedComments({ discussions, onShow }: {
  discussions: readonly DiscussionView[];
  onShow(discussionId: string): void;
}) {
  const shown = discussions.slice(0, ASKED_COMMENTS_SHOWN);
  return <>
    <List label="Comments">
      {shown.map((discussion) => {
        // A place is a file and line; a review's own words have none.
        const file = discussion.path?.split('/').at(-1);
        const place = file && `${file}${discussion.line ? `:${discussion.line}` : ''}`;
        return (
          <Row key={discussion.id} onPress={() => onShow(discussion.id)}
            name={discussions.length > 1 ? <><Text>{discussionAuthor(discussion) ?? 'Unknown'}</Text> <Text tone="quiet">{discussionSummary(discussion)}</Text></> : 'The whole thread'}
            label={[discussionAuthor(discussion) ?? 'Unknown', discussionSummary(discussion), place].filter(Boolean).join(' ')}
            note={place ? <Text role="code" title={discussion.path}>{place}</Text> : undefined} />
        );
      })}
    </List>
    {discussions.length > shown.length ? <Text role="note">{discussions.length - shown.length} more</Text> : null}
  </>;
}

/** A check by its page when it has one, else by its name. */
const checkKey = (check: PullRequestRecordCheckRow) => check.link ?? check.name;
