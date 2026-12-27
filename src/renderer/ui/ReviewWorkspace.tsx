import { useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { AgentReviewGateStatus } from '../../shared/contracts';
import type { ReviewMode } from '../model/reviewNavigation';
import { sameScope } from '../model/reviewScope';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Menu, type MenuItem } from '../parts/Menu';
import { NearView, NearViewContext } from '../parts/nearView';
import { FactLine, Line } from '../parts/Line';
import { Page } from '../parts/Page';
import { State } from '../parts/State';
import { StepReasons, Steps, saidHere } from '../parts/steps';
import { Spoken, Text, Time } from '../parts/Text';
import { OpenTargetContextMenu } from './OpenTargetMenu';
import { Presence } from '../parts/presence';
import { ReviewDiff } from './ReviewDiff';
import { ReviewGuide } from './ReviewGuide';
import { ReviewNavigator, type ReviewRailState } from './ReviewNavigator';
import { ReviewOutcome, ReviewRequestSheet } from './ReviewRequest';
import { useClock } from './chat/useClock';
import { ActionError } from '../parts/Notice';
import { useReviewKeys } from './useReviewKeys';
import { ReviewActionsProvider, ReviewBandsProvider, useReviewModel, type ReviewWorkspaceProps } from './useReviewModel';
import { Notice } from '../parts/Notice';
import { Segmented } from '../parts/Segmented';

export type { ReviewWorkspaceProps } from './useReviewModel';

const MODES: ReadonlyArray<{ mode: ReviewMode; label: string }> = [{ mode: 'guide', label: 'Guide' }, { mode: 'diff', label: 'Diff' }];

/**
 * The agent review's state in the Review bar. Where people already reviewed
 * the pull request, no agent review is not "not reviewed".
 */
function reviewHeadline(status: AgentReviewGateStatus | undefined, openCount: number, working?: boolean, peopleReviewed?: boolean): { label: string; tone?: 'failed' | 'waiting' | 'done' } {
  if (working && status !== 'RUNNING') return { label: 'Fixing review feedback' };
  switch (status) {
    case 'RUNNING': return { label: 'Reviewing' };
    // The diff changed after the review.
    case 'STALE': return { label: 'Review out of date', tone: 'waiting' };
    case 'PASSED': return { label: 'Review passed', tone: 'done' };
    case 'NEEDS_CHANGES': return openCount > 0 ? { label: 'Needs changes', tone: 'waiting' } : { label: 'No open findings', tone: 'done' };
    case 'INCONCLUSIVE': return { label: 'Review inconclusive', tone: 'waiting' };
    case 'FAILED': return { label: 'Review failed', tone: 'failed' };
    case 'CANCELED': return { label: 'Review stopped', tone: 'waiting' };
    default: return { label: peopleReviewed ? 'No agent review' : 'Not reviewed' };
  }
}

/**
 * The Review tab: what changed, read in the order that matters, with the
 * reviewer's findings and the person's own comments on the code they are about.
 * The bar holds the mode, the review's state and, in the Diff, what is compared;
 * the mode reads the change in the one scroller both share (the Guide stage by
 * stage, the Diff beside its navigator); the foot holds the request and the
 * tab's one decision.
 */
export function ReviewWorkspace(props: ReviewWorkspaceProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const model = useReviewModel(props, scrollerRef);
  // Which file bodies and runs of rows are near the scroller's view, so only those rows are in the document.
  const [nearView] = useState(() => new NearView());
  useLayoutEffect(() => (scrollerRef.current ? nearView.connect(scrollerRef.current) : undefined), [nearView]);
  const [rail, setRail] = useState<ReviewRailState>({ rail: 'files', query: '' });
  const changeRail = (next: Partial<ReviewRailState>) => setRail((now) => ({ ...now, ...next }));
  // / finds a file: the navigator shows the files, and its filter takes the caret.
  const onKeyDown = useReviewKeys(model, {
    findFile: () => {
      flushSync(() => changeRail({ rail: 'files' }));
      filterRef.current?.focus();
      filterRef.current?.select();
    }
  });
  const { review, plan, draft } = props;
  const { actions, scope, mode, guide } = model;
  const diffMode = mode === 'diff';

  // Commits are numbered in the menu; every other choice keeps their column, as the stages' menu does.
  const numbered = model.scopeChoices.some((choice) => choice.lead);
  const scopeItems: MenuItem[] = [
    ...model.scopeChoices.map((choice): MenuItem => ({
      id: choice.scope.kind === 'commit' ? `commit:${choice.scope.sha}` : choice.scope.kind,
      label: choice.label,
      ...(numbered ? { lead: choice.lead ?? '' } : {}),
      ...(choice.meta ? { meta: choice.meta } : {}),
      separated: choice.separated,
      pressed: sameScope(choice.scope, scope),
      onSelect: () => actions.setScope(choice.scope)
    })),
    ...(props.comparison ? [{
      id: 'comparison', label: 'Change comparison…', meta: props.comparison.label, separated: true,
      disabled: Boolean(props.comparison.disabledReason), disabledReason: props.comparison.disabledReason, onSelect: props.comparison.onChange
    }] : [])
  ];
  const viewItems: MenuItem[] = [
    { id: 'importance', label: 'By importance', description: 'Findings, then code with its tests', pressed: model.order === 'importance', onSelect: () => actions.setOrder('importance') },
    { id: 'path', label: 'By path', pressed: model.order === 'path', onSelect: () => actions.setOrder('path') },
    { id: 'expand', label: 'Expand all files', separated: true, onSelect: () => actions.setAllCollapsed(false) },
    { id: 'collapse', label: 'Collapse all files', onSelect: () => actions.setAllCollapsed(true) }
  ];

  const headline = reviewHeadline(review?.status, model.openFindings.length, review?.working, model.discussions.length > 0);
  // A finished review that still matches the code needs no call to run again.
  const rerunSettled = Boolean(review && !review.working && (review.status === 'PASSED' || review.status === 'NEEDS_CHANGES' || review.status === 'INCONCLUSIVE'));
  // Without a walkthrough, the Guide states why, and the review that writes one, where the walkthrough would be.
  // An earlier one is the review's: the bar says the review is out of date, with the review that refreshes it.
  const guideHoldsRun = !diffMode && (guide.status === 'none' || guide.status === 'unavailable');
  const requestChanges = props.requestChanges && { ...props.requestChanges, onSubmit: actions.submitRequest };
  const { runLeads } = model;
  const workId = useId();
  const sheetId = useId();
  const summaryRef = useRef<HTMLButtonElement>(null);
  const run = props.runReview;
  // Why the decisions below wait, once, whatever the bar leads with: each held control says it too.
  const heldReason = model.held ? <Text role="note">{model.held.reason}</Text> : null;

  const running = review?.status === 'RUNNING';
  const time = running
    // A review under way shows its time running, or none while it is only as last read.
    ? props.reviewing?.startedAt && !props.reviewing.still ? <Elapsed since={props.reviewing.startedAt} /> : null
    : review?.reviewedAt && review.status !== 'NOT_RUN' && !review.working ? <Text role="note"><Time value={review.reviewedAt} /></Text> : null;
  const bar = props.historical ? (
    <Line end={<Button onPress={props.historical.onBack}>Back to current changes</Button>}>
      <Text role="name">{props.historical.capturedAt ? 'Earlier version' : 'Earlier version not kept'}</Text>
      {props.historical.capturedAt ? <Text role="note"><FactLine facts={[
        ...(props.historical.headSha ? [<Text key="sha" role="code" tone="quiet">{props.historical.headSha.slice(0, 8)}</Text>] : []),
        <Time key="at" value={props.historical.capturedAt} />
      ]} /></Text> : null}
      {heldReason}
    </Line>
  ) : (
    <Line end={diffMode ? <>
      <Menu
        look="chip"
        label="Changes to show"
        selection="single"
        side="bottom"
        wide={numbered}
        trigger={model.scopeChoices.find((choice) => sameScope(choice.scope, scope))?.label ?? 'All changes'}
        items={scopeItems}
      />
      {/* While a commit is read, the next and previous ones are a step away; after the menu, so they never move. */}
      {scope.kind === 'commit' ? <>
        <IconButton icon="chevron-left" label="Previous commit" shortcut="[" disabled={!model.commitSteps.previous} onPress={() => actions.stepCommit(-1)} />
        <IconButton icon="chevron-right" label="Next commit" shortcut="]" disabled={!model.commitSteps.next} onPress={() => actions.stepCommit(1)} />
      </> : null}
      <Menu label="View options" tooltip="View" side="bottom" icon="view" items={viewItems} />
    </> : null}>
      <Segmented label="Read as" panel={workId} shortcut="G" value={mode} onChange={(next) => actions.setMode(next)} options={MODES.map(({ mode: value, label }) => ({ value, label }))} />
      {props.agentRequest ? <>
        <State tone="waiting">{props.agentRequest.label}</State>
        <Steps><Button onPress={props.agentRequest.onOpen}>{props.agentRequest.action}</Button></Steps>
        {heldReason}
      </> : <>
        <State tone={headline.tone ?? 'quiet'} moving={(running || review?.working) && !props.reviewing?.still}>{headline.label}</State>
        {time}
        {heldReason}
        {/* A finished, current review can run again from beside its time; held, it keeps its place. */}
        {rerunSettled && run && (run.state.busy || !run.disabledReason || model.held) && !guideHoldsRun ? (
          <IconButton icon="again" label={run.label} busy={run.state.busy} held={model.held?.reason} onPress={run.onRun} />
        ) : null}
        {/* The review that changes the state sits beside it, as a step with a ground; scope and view keep the far end. */}
        {run && !rerunSettled && !guideHoldsRun ? (
          <StepReasons.Provider value={heldReason ? saidHere : undefined}><Steps><Button look={runLeads ? 'main' : 'plain'} state={run.state} busy="Starting…" held={run.disabledReason} onPress={run.onRun}>{run.label}</Button></Steps></StepReasons.Provider>
        ) : null}
      </>}
    </Line>
  );
  // A file shown alone has the page for itself.
  const alone = Boolean(model.focusedFile);
  const outcome = {
    plan,
    comments: draft.comments,
    note: draft.note,
    onNoteChange: actions.setNote,
    request: requestChanges,
    finish: props.finish,
    leads: model.footLeads,
    sheetOpen: model.sheetOpen,
    onSheetOpenChange: actions.setSheetOpen,
    onIncludeFinding: actions.setIncluded,
    onIncludeDiscussion: actions.setDiscussionIncluded,
    onShowDiscussion: (discussionId: string) => { actions.setSheetOpen(false); actions.showDiscussion(discussionId); },
    onDismissFinding: actions.openDismiss,
    onDeleteComment: actions.deleteComment,
    onShowFinding: (findingId: string) => { actions.setSheetOpen(false); actions.showFinding(findingId); },
    onShowComment: (commentId: string) => { actions.setSheetOpen(false); actions.showComment(commentId); }
  };

  return (
    <ReviewActionsProvider value={actions}>
      <ReviewBandsProvider value={model.bands}>
        <Page label="Review" fills onKeyDown={onKeyDown} bar={alone ? null : bar} notice={alone ? null : <>
          {/* Running or stopping the review says why it failed under the bar, wherever its control sat. */}
          <ActionError error={run?.state.error ?? props.reviewing?.stop.error} />
          {/* Before a walkthrough, the Guide says why where the walkthrough would be. */}
          {review?.failure && !guideHoldsRun ? <Notice tone="waiting" action={review.failureStep ? <Button onPress={review.failureStep.onPress}>{review.failureStep.label}</Button> : null}>{review.failure}</Notice> : null}
          {/* The Guide reads the capture too until a walkthrough brings its own code. */}
          {model.incomplete && (diffMode || !model.guide.model) ? <Notice tone="waiting">Some changes could not be read. Other files may have changed too.</Notice> : null}
        </>} foot={alone || props.historical || props.readOnly ? null : <ReviewOutcome {...outcome} sheetId={sheetId} summaryRef={summaryRef} />}>
          {diffMode && !alone ? <ReviewNavigator model={model} state={rail} onState={changeRail} filterRef={filterRef} /> : null}
          {/* One scroller for the code, whichever mode reads it. */}
          <Page key="code" label={diffMode ? 'Diff' : 'Guide'} scroller={scrollerRef} width={diffMode && !alone ? undefined : 'edge'} id={workId}>
            <NearViewContext.Provider value={nearView}>
              {diffMode ? <ReviewDiff model={model} /> : <ReviewGuide model={model} />}
            </NearViewContext.Provider>
          </Page>
          <Presence>{model.sheetOpen && !alone ? <ReviewRequestSheet {...outcome} id={sheetId} summaryRef={summaryRef} /> : null}</Presence>
          <Presence>{model.pathMenu ? (
            <OpenTargetContextMenu target={model.pathMenu.target} position={model.pathMenu.position}
              {...(model.pathMenu.onRevert ? { steps: [{ id: 'revert', label: 'Revert this change', separated: true, onSelect: model.pathMenu.onRevert }] } : {})} onClose={actions.closePathMenu} onError={actions.notifyError} />
          ) : null}</Presence>
        </Page>
      </ReviewBandsProvider>
    </ReviewActionsProvider>
  );
}

function Elapsed({ since }: { since: string }) {
  return <Text role="note"><Spoken words="">{useClock(since)}</Spoken></Text>;
}
