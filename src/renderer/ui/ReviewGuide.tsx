import { useMemo } from 'react';
import { pluralize } from '../model/formatting';
import { stageProgress } from '../model/reviewWalkthrough';
import { Button } from '../parts/Button';
import { Stage } from '../parts/Columns';
import { DiffFiles, DiffStat } from '../parts/Diff';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Quote } from '../parts/Quote';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Bone, CodeSkeleton, Skeleton } from '../parts/Skeleton';
import { Steps } from '../parts/steps';
import { Text } from '../parts/Text';
import { GeneralBands } from './ReviewBands';
import { GuideFileUnit, GuideStageSection, type GuideScope } from './ReviewGuideStage';
import { GuideAttentionList, GuideInlines, guideByline } from './ReviewGuideParts';
import type { ReviewModel } from './useReviewModel';

/**
 * The Guide: the walkthrough the review wrote, intent by intent, over the code
 * it read. One scroll of stages: the overview (the account, what deserves
 * attention, and the map of intents), then each stage beside its code. Before a
 * walkthrough, its place, the review that writes it, and the change's files by folder.
 */
export function ReviewGuide({ model }: { model: ReviewModel }) {
  const { guide } = model;
  // Disclosures the person opens in this visit fade in; those open before show still.
  const entries = useMemo(() => new Map(model.ordered.map((entry) => [entry.file.id, entry])), [model.ordered]);
  const { notes } = model;
  const scope: GuideScope = { model, entries, notes };
  if (guide.status === 'loading') return <GuideReading author={guide.author} />;
  if (guide.status !== 'ready' || !guide.model) return <GuideBeforeWalkthrough scope={scope} />;
  const { stages } = guide.model;
  return (
    <>
      {stages.length > 1 ? <GuideOverview model={model} /> : null}
      {stages.map((stage) => <GuideStageSection key={stage.section} scope={scope} stage={stage} count={stages.length} />)}
    </>
  );
}

/**
 * The overview: who wrote the walkthrough, its summary quoted, and what
 * deserves attention; beside them the map, one row per intent with its first
 * sentence and its files viewed. Feedback with no place in the change sits
 * under it, framed as the Diff frames it.
 */
function GuideOverview({ model }: { model: ReviewModel }) {
  const { guide, actions } = model;
  const walkthrough = guide.model!;
  return (
    <Stage id="overview" label="Overview" place={guideByline(guide.author)} words={<>
      <Quote><Text tone="soft"><GuideInlines parts={walkthrough.summary} /></Text></Quote>
      {walkthrough.attention.length ? <GuideAttentionList items={walkthrough.attention} actions={actions} /> : null}
    </>}>
      <Section title={pluralize(walkthrough.stages.length, 'intent')} steps={<Text role="note">Viewed</Text>}><List ordered>
        {walkthrough.stages.map((stage) => {
          const { viewed, total } = stageProgress(stage, model.viewedIds);
          return (
            <Row key={stage.section} lead={<Text role="note">{stage.section + 1}</Text>} whole name={<Text role="name" tone={viewed === total ? 'quiet' : undefined}>{stage.title}</Text>}
              label={`${stage.section + 1}. ${stage.title}, ${viewed} of ${total} viewed`} end={`${viewed}/${total}`} note={stage.lead.length ? <GuideInlines parts={stage.lead} /> : null} onPress={() => actions.showStage(stage.section)} />
          );
        })}
      </List></Section>
      {/* Feedback with no place in the code the Guide reads, framed as the Diff frames it. */}
      {guide.outside.findings.length || guide.outside.discussions.length ? (
        <Section title="Outside the change"><DiffFiles numbers={model.gutterWidth}><GeneralBands findings={guide.outside.findings} discussions={guide.outside.discussions} label="Outside the change" /></DiffFiles></Section>
      ) : null}
    </Stage>
  );
}

/**
 * Before a walkthrough, the column holds its place: the byline, then what the
 * change is from facts alone and the review that writes it; while a review
 * writes it, when it comes, the review's latest step and Stop; when none could
 * be kept, why, and the review again. Beside it, the change's files by folder,
 * each folded to its head, after any feedback with no place in them. Nothing
 * runs on the code until the person asks.
 */
function GuideBeforeWalkthrough({ scope }: { scope: GuideScope }) {
  const { model } = scope;
  const { guide, props } = model;
  const run = props.runReview;
  const reviewing = guide.status === 'running' ? props.reviewing : undefined;
  const totals = useMemo(() => model.ordered.reduce(
    (sum, { file }) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
    { additions: 0, deletions: 0 }
  ), [model.ordered]);
  const running = guide.status === 'running';
  return (
    <Stage id="folders" label="The change by folder" place={guideByline(reviewing?.agent)} title={running ? 'Arrives with the review' : props.review?.failure ?? guide.reason ?? 'Not written yet'} words={<>
      {running ? reviewing?.activity ? <Text role="note" lines={1} title={reviewing.activity}>{reviewing.activity}</Text> : null
        // Without files, why: the capture could not be read, or holds none.
        : model.reading ? <Bone size="short" /> : model.ordered.length === 0 && model.emptyText ? <Text tone="soft">{model.emptyText}</Text>
          : <Line><Text tone="soft">{pluralize(model.ordered.length, 'file')} changed</Text><DiffStat additions={totals.additions} deletions={totals.deletions} /></Line>}
      {running ? reviewing?.onStop ? <Steps><Button state={reviewing.stop} onPress={reviewing.onStop}>Stop review</Button></Steps> : null
        : run ? <Steps><Button look={model.runLeads || !model.footLeads ? 'main' : 'plain'} state={run.state} busy="Starting…" held={run.disabledReason} onPress={run.onRun}>{run.label}</Button>{props.review?.failureStep ? <Button onPress={props.review.failureStep.onPress}>{props.review.failureStep.label}</Button> : null}</Steps> : null}
    </>}>
      {guide.outside.findings.length || guide.outside.discussions.length ? <DiffFiles numbers={model.gutterWidth}><GeneralBands findings={guide.outside.findings} discussions={guide.outside.discussions} /></DiffFiles> : null}
      {guide.folders.map(({ folder, fileIds }) => (
        <Section key={folder} {...(folder ? { title: <Text role="code" tone="quiet">{folder}</Text> } : { label: 'Top level' })}>
          <DiffFiles numbers={model.gutterWidth}>{fileIds.map((fileId) => <GuideFileUnit key={fileId} scope={scope} fileId={fileId} />)}</DiffFiles>
        </Section>
      ))}
    </Stage>
  );
}

/** While a walkthrough is read: its byline at once, and its summary and first files holding their places. */
function GuideReading({ author }: { author?: string }) {
  return <Stage id="reading" label="Reading the walkthrough" place={guideByline(author)} words={<Quote><Skeleton><Bone /><Bone /><Bone size="medium" /></Skeleton></Quote>}><CodeSkeleton /></Stage>;
}
