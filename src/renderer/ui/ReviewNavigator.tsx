import { useCallback, useId, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { remoteProviderName, type AgentReviewResolvedFinding, type ReviewComment } from '../../shared/contracts';
import { discussionAuthor, discussionSummary, type DiscussionView } from '../model/pullRequestFeedback';
import type { ReviewRequestPlan } from '../model/reviewFollowUp';
import { matchesFileQuery } from '../model/reviewNavigation';
import { discussionStateWord } from '../model/reviewRounds';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import type { OrderedReviewFile } from '../model/reviewOrder';
import { ReviewFileRow } from './ReviewFileRow';
import { Severity, settledLabel } from './Severity';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { FactLine } from '../parts/Line';
import { SideGroup, SideList } from '../parts/SideList';
import { RowsSkeleton, Skeleton } from '../parts/Skeleton';
import type { ReviewModel } from './useReviewModel';
import { SearchField } from '../parts/SearchField';
import { Segmented } from '../parts/Segmented';
import { Spoken, Text } from '../parts/Text';
import { Empty } from '../parts/Empty';

export type ReviewRail = 'files' | 'feedback';

/** What the list beside the Diff shows. The workspace keeps it, so a trip to the Guide and back finds it as it was. */
export interface ReviewRailState { rail: ReviewRail; query: string }

/**
 * The list beside the Diff: its switch on top, then the files in reading order under a filter, or every finding, comment and
 * discussion by what happens to it.
 */
export function ReviewNavigator({ model, state: { rail, query }, onState, filterRef, onWent }: {
  model: ReviewModel;
  state: ReviewRailState;
  onState(next: Partial<ReviewRailState>): void;
  /** The filter's field, which / puts the caret in. */
  filterRef: RefObject<HTMLInputElement | null>;
  /** The person chose what to see. */
  onWent?(): void;
}) {
  const { actions, props } = model;
  const comments = props.draft.comments;
  const { notes } = model;
  const panelId = useId();
  const openFile = useCallback((fileId: string) => { onWent?.(); actions.showFile(fileId, { open: true }); }, [actions, onWent]);
  const viewedCount = model.ordered.filter(({ file }) => model.viewedIds.has(file.id)).length;
  const fileCount = model.ordered.filter((entry) => !entry.leftOut).length;
  const feedbackCount = (props.findingsSendable ? props.plan.send.length + props.plan.sent.length + props.plan.suggestions.length : model.openFindings.length) +
    comments.length + model.discussions.filter((discussion) => !discussion.resolved).length;
  const matches = query.trim() ? model.ordered.filter(({ file }) => matchesFileQuery(file.path, query)) : model.ordered;
  const fileRow = ({ file }: OrderedReviewFile) => (
    <ReviewFileRow
      key={file.id}
      file={file}
      current={model.activeFileId === file.id}
      viewed={model.viewedIds.has(file.id)}
      feedback={notes.get(file.id)?.count ?? 0}
      blocking={notes.get(file.id)?.blocking ?? false}
      onSelect={openFile}
    />
  );
  const inChange = matches.filter((entry) => !entry.leftOut);
  const leftOut = matches.filter((entry) => entry.leftOut);
  return (
    <SideList label={rail === 'files' ? 'Files' : 'Feedback'} wide busy={model.reading} panel={panelId} foot={null} head={<>
      <Segmented label="Show" panel={panelId} fills value={rail} onChange={(next) => onState({ rail: next })} options={[
        { value: 'files', label: 'Files', count: model.reading ? null : viewedCount ? <Spoken words={`${viewedCount} of ${fileCount} viewed`}>{viewedCount}/{fileCount}</Spoken> : fileCount },
        { value: 'feedback', label: 'Feedback', count: feedbackCount }
      ]} />
      {rail === 'files' ? <SearchField ref={filterRef} label="Filter files" value={query} onChange={(next) => onState({ query: next })} onKeyDown={(event) => {
        // Enter goes to the first file that matches; Escape clears the filter, then hands the keys back to the code.
        if (event.key === 'Enter' && matches[0]) { event.preventDefault(); openFile(matches[0].file.id); }
        if (event.key === 'Escape' && !query) { event.preventDefault(); actions.scroller()?.focus({ preventScroll: true }); }
      }} /> : null}
    </>}>
      {rail === 'feedback' ? (
        <FeedbackList
          plan={props.plan}
          findingsSendable={props.findingsSendable}
          findings={props.findings}
          comments={comments}
          discussions={model.discussions}
          moreDiscussionsUrl={props.moreDiscussionsUrl}
          resolved={props.resolvedFindings ?? []}
          focusedFindingId={model.focusedFindingId}
          focusedDiscussionId={model.focusedDiscussionId}
          onShowFinding={(id) => { onWent?.(); actions.showFinding(id); }}
          onShowComment={(id) => { onWent?.(); actions.showComment(id); }}
          onShowDiscussion={(id) => { onWent?.(); actions.showDiscussion(id); }}
        />
      ) : matches.length ? <>
        {inChange.length ? <List>{inChange.map(fileRow)}</List> : null}
        {leftOut.length ? <SideGroup name="Left out"><List>{leftOut.map(fileRow)}</List></SideGroup> : null}
      </> : model.reading ? <Skeleton><RowsSkeleton /></Skeleton> : model.ordered.length ? <Empty size="sm">No files match</Empty> : null}
    </SideList>
  );
}

/**
 * Every finding, comment and pull request discussion, grouped by what happens
 * to it: sent with the request, offered as a suggestion, still on the platform,
 * or, for an out-of-date review, its findings as context. What is settled
 * (dismissed, accepted, resolved) folds into one last group.
 */
function FeedbackList({ plan, findingsSendable, findings, comments, discussions, moreDiscussionsUrl, resolved, focusedFindingId, focusedDiscussionId, onShowFinding, onShowComment, onShowDiscussion }: {
  plan: ReviewRequestPlan;
  findingsSendable: boolean;
  findings: readonly ReviewFindingView[];
  comments: readonly ReviewComment[];
  discussions: readonly DiscussionView[];
  moreDiscussionsUrl?: string;
  resolved: readonly AgentReviewResolvedFinding[];
  focusedFindingId?: string;
  focusedDiscussionId?: string;
  onShowFinding(findingId: string): void;
  onShowComment(commentId: string): void;
  onShowDiscussion(discussionId: string): void;
}) {
  const [settledOpen, setSettledOpen] = useState(false);
  const findingRow = (finding: ReviewFindingView, state?: string) => (
    <FeedbackRow
      key={finding.id}
      text={finding.title}
      lead={<Severity finding={finding} />}
      state={state}
      place={placeOf(finding)}
      current={focusedFindingId === finding.id}
      onSelect={() => onShowFinding(finding.id)}
    />
  );
  const commentRow = (comment: ReviewComment) => (
    <FeedbackRow key={comment.id} text={comment.text} lead="You" place={placeOf(comment)} onSelect={() => onShowComment(comment.id)} />
  );
  // Other people's words lead with what they said; who said it follows with its state and place.
  const discussionRow = (discussion: DiscussionView) => {
    const state = discussionStateWord(discussion);
    return (
      <FeedbackRow
        key={discussion.id}
        text={discussionSummary(discussion)}
        lead={discussionAuthor(discussion) ?? 'Unknown'}
        state={state}
        stateTone={discussion.sent?.outcome === 'NEEDS_DECISION' && !discussion.resolved ? 'waiting' : undefined}
        place={placeOf(discussion)}
        current={focusedDiscussionId === discussion.id}
        onSelect={() => onShowDiscussion(discussion.id)}
      />
    );
  };
  // A resolved finding is no longer in the code, so it has nowhere to go to.
  const resolvedRow = (finding: AgentReviewResolvedFinding) => (
    <FeedbackRow key={finding.previousFindingId} text={finding.title} lead="Resolved" state={finding.note} />
  );
  const platform = discussions[0] ? remoteProviderName(discussions[0].provider) : undefined;
  const added = new Set(plan.discussions.map((discussion) => discussion.id));
  // On the platform: what still asks for something and was not sent, then what was sent, then remarks.
  const onPlatform = discussions
    .filter((discussion) => !discussion.resolved && !added.has(discussion.id))
    .sort((left, right) => discussionRank(left) - discussionRank(right));
  // A bounded read says so where the discussions are listed, with the way to the rest.
  const more = platform && moreDiscussionsUrl
    ? <Text role="note"><Link href={moreDiscussionsUrl}>More on {platform}</Link></Text>
    : undefined;
  const onPlatformGroup = platform ? [{ label: `On ${platform}`, rows: onPlatform.map(discussionRow), end: more }] : [];
  const groups: Array<{ label: string; rows: ReactElement[]; end?: ReactElement }> = findingsSendable
    ? [
      { label: 'To send', rows: [...plan.send.map((finding) => findingRow(finding)), ...plan.discussions.map(discussionRow), ...comments.map(commentRow)] },
      { label: 'Sent', rows: plan.sent.map((finding) => findingRow(finding)) },
      { label: 'Suggestions', rows: plan.suggestions.map((finding) => findingRow(finding)) },
      ...onPlatformGroup
    ]
    : [
      { label: 'To send', rows: [...plan.discussions.map(discussionRow), ...comments.map(commentRow)] },
      ...onPlatformGroup,
      { label: 'From the earlier review', rows: findings.map((finding) => findingRow(finding, finding.state === 'OPEN' ? undefined : settledLabel(finding))) }
    ];
  const settled = [
    ...(findingsSendable ? [...plan.settled.map((finding) => findingRow(finding, settledLabel(finding))), ...resolved.map(resolvedRow)] : []),
    ...discussions.filter((discussion) => discussion.resolved).map(discussionRow)
  ];
  const shown = groups.filter((group) => group.rows.length > 0 || group.end);
  if (!shown.length && !settled.length) return <Empty size="sm">No feedback</Empty>;
  return (
    <>
      {shown.map((group) => (
        <SideGroup key={group.label} name={group.label} count={group.rows.length} steps={group.end}><List>{group.rows}</List></SideGroup>
      ))}
      {settled.length ? <SideGroup name="Settled" count={settled.length} open={settledOpen} onOpen={() => setSettledOpen(!settledOpen)}><List>{settled}</List></SideGroup> : null}
    </>
  );
}

/** What was said, and under it who said it or how grave it is, its state and where it is. */
function FeedbackRow({ text, lead, state, stateTone, place, current, onSelect }: {
  text: string;
  lead: ReactNode;
  state?: string;
  stateTone?: 'waiting';
  place?: { short: string; full: string };
  current?: boolean;
  onSelect?(): void;
}) {
  const facts = [
    lead,
    ...(state ? [stateTone ? <Text key="state" role="note" tone={stateTone}>{state}</Text> : state] : []),
    ...(place ? [<Text key="place" role="code" tone="quiet" title={place.full}>{place.short}</Text>] : [])
  ];
  return <Row name={text} note={<FactLine facts={facts} />} {...(current ? { current } : {})} {...(onSelect ? { onPress: onSelect } : {})} />;
}

/** Where an item is, short for the rail ("cli.js:69"), and whole for its title. */
function placeOf(item: { path?: string; line?: number; endLine?: number }): { short: string; full: string } | undefined {
  if (!item.path) return undefined;
  const lines = item.line ? `:${item.line}${item.endLine && item.endLine > item.line ? `–${item.endLine}` : ''}` : '';
  return { short: `${item.path.split('/').at(-1) ?? item.path}${lines}`, full: `${item.path}${lines}` };
}

/** Open and unsent first, then sent, then remarks that ask for nothing. */
function discussionRank(discussion: DiscussionView): number {
  return discussion.open ? (discussion.sent ? 1 : 0) : 2;
}
