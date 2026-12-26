import { memo } from 'react';
import { Icon } from '../parts/Icon';
import { diffLineCode, type DiffLine } from '../model/diffEvidence';
import type { TokenLine } from '../model/syntaxHighlight';
import { SyntaxCode } from '../parts/Code';
import { useOptionalReviewActions } from './useReviewModel';
import { piece } from '../parts/piece';

/**
 * One row of a file's diff: the line number (the old side's on a removed line),
 * which is the comment control, the marker, and the code in its syntax colour.
 * It renders again only when its own inputs change, and carries its place
 * (`data-line-anchor`) for what points at a line.
 */
export const ReviewLine = memo(function ReviewLine({ path, fileId, blockId, line, index, place, selected, marked, commentable, plain, tokens }: {
  path: string;
  fileId: string;
  blockId: string;
  line: DiffLine;
  /** The line's position in its block. */
  index: number;
  /** Its place (`linePlace`), for what points at a line. */
  place?: string;
  /** In the range chosen in the gutter. */
  selected: boolean;
  /** Among the lines the last move chose. */
  marked: boolean;
  /** Pressing the number comments on the line; only in the Review tab. */
  commentable: boolean;
  /** A new file's line, read as plain code: every line is added, which its file's head says once. */
  plain?: boolean;
  /** The code's syntax colour, once its side is tokenized. */
  tokens?: TokenLine;
}) {
  // Outside the Review tab a line is read only: no comment, menu or range.
  const actions = useOptionalReviewActions();
  const removed = line.kind === 'deletion';
  const number = removed ? line.oldLine : line.newLine;
  const kind = plain ? 'context' : line.kind;
  return (
    <div
      className={`tm-diffline tm-diffline--${kind} tm-diffline--annotated${selected ? ' tm-diffline--selected' : ''}`}
      data-line-anchor={place}
      data-marked={marked ? '' : undefined}
      onContextMenu={actions ? (event) => actions.openPathMenu(path, event, line.newLine ?? line.oldLine) : undefined}
    >
      {/* The number is the comment control: press or drag across numbers to comment on a range. */}
      <span
        className="tm-diffline__num"
        {...piece('review-line-number')}
        onPointerDown={commentable && actions ? (event) => actions.beginSelect(fileId, blockId, index, event) : undefined}
        onPointerEnter={actions ? () => actions.extendSelect(fileId, blockId, index) : undefined}
      >
        {commentable && actions ? (
          <button
            type="button"
            className="tm-review-line__comment"
            {...piece('review-line-comment')}
            aria-label={`Comment on ${removed ? 'removed ' : ''}line ${number}`}
            // A pointer comments through the gutter press; this handles the keyboard.
            onClick={(event) => { if (event.detail === 0) actions.commentOnLine(fileId, blockId, index); }}
          >
            <Icon name="plus" size={12} />
          </button>
        ) : null}
        {number ?? ''}
      </span>
      <span className="tm-diffline__marker" aria-hidden="true">
        {kind === 'addition' ? '+' : removed ? '−' : ''}
      </span>
      <SyntaxCode text={diffLineCode(line)} tokens={tokens} kind={kind} />
    </div>
  );
});
