import { memo, type ReactNode } from 'react';
import type { DiffLine as Line } from '../model/diffEvidence';
import type { TokenLine } from '../model/syntaxHighlight';
import { DiffLine } from '../parts/Diff';
import { useReviewActions } from './useReviewModel';

/** One line of a file and what a person does with it: write about it, pull a range from its number, or open the file there. It renders again only when its own inputs change. */
export const ReviewLine = memo(function ReviewLine({ path, fileId, blockId, line, index, place, selected, marked, commentable, plain, tokens, children }: {
  path: string;
  fileId: string;
  blockId: string;
  line: Line;
  /** The line's position in its block. */
  index: number;
  /** Its place (`linePlace`), for what points at a line. */
  place?: string;
  /** In the range chosen in the gutter. */
  selected: boolean;
  /** Among the lines the last move chose. */
  marked: boolean;
  commentable: boolean;
  /** A new file's line, read as plain code: every line is added, which its file's head says once. */
  plain?: boolean;
  /** The code's syntax colour, once its side is tokenized. */
  tokens?: TokenLine;
  /** What is said about it. */
  children?: ReactNode;
}) {
  const actions = useReviewActions();
  return (
    <DiffLine line={line} place={place} plain={plain} tokens={tokens} chosen={selected} marked={marked}
      onComment={commentable ? () => actions.commentOnLine(fileId, blockId, index) : undefined}
      onNumberPress={(event) => actions.beginSelect(fileId, blockId, index, event)}
      onNumberEnter={() => actions.extendSelect(fileId, blockId, index)}
      onContextMenu={(event) => actions.openPathMenu(path, event, line.newLine ?? line.oldLine, { fileId, blockId, index })}
    >{children}</DiffLine>
  );
});
