import { GeneralBands } from './ReviewBands';
import { ReviewBrief, ReviewCommitBrief } from './ReviewBrief';
import { ReviewFileUnit, fileUnitProps } from './ReviewFileUnit';
import { CodeSkeleton, Skeleton } from '../parts/Skeleton';
import type { ReviewModel } from './useReviewModel';
import { Empty } from '../parts/Empty';

/**
 * The Diff: the complete review, file by file in the order that matters. The
 * brief states the facts first, or a commit's own when the Diff reads one;
 * feedback without a place in the files sits above them, framed as a file is.
 */
export function ReviewDiff({ model }: { model: ReviewModel }) {
  const { anchors, focusedFile } = model;
  return (
    <div className="tm-review__diff">
      {model.commit ? <ReviewCommitBrief {...model.commit} /> : null}
      {model.brief ? <ReviewBrief content={model.brief} folded={model.briefFolded} onFoldedChange={model.actions.foldBrief} /> : null}
      {model.reading ? <div aria-busy="true"><Skeleton><CodeSkeleton /></Skeleton></div> : null}
      {model.emptyText ? <Empty>{model.emptyText}</Empty> : null}
      <GeneralBands findings={anchors.findings.general} discussions={anchors.discussions.general} />
      {model.ordered.map((entry) => {
        const { id } = entry.file;
        return <ReviewFileUnit key={id} {...fileUnitProps(model, entry)} fullScreen={focusedFile === id} hidden={Boolean(focusedFile) && focusedFile !== id} />;
      })}
    </div>
  );
}
