import { memo, useState } from 'react';
import { isBlockingFinding, type WorktreeRecord } from '../../shared/contracts';
import type { DiffBlock as Block, DiffFile as ChangedFile } from '../model/diffEvidence';
import { discussionAuthor, discussionSummary, type DiscussionView } from '../model/pullRequestFeedback';
import type { WholeFileState } from '../model/reviewContext';
import type { OrderedReviewFile } from '../model/reviewOrder';
import type { ReviewAnchors } from '../model/reviewReading';
import { buildReviewDiffRows, fileLineAnchor, lineAnchorKey, linePlace, reviewRowRange, selectionRange, type ReviewDiffRow, type ReviewFindingView } from '../model/reviewWorkspace';
import { Menu, type MenuItem } from '../parts/Menu';
import { hunkRanges, revertsChanges } from '../model/revert';
import { Button } from '../parts/Button';
import { DiffBlock, DiffFile, DiffGap } from '../parts/Diff';
import { ExpandToggle } from './ExpandToggle';
import { FileMark, fileStatusLabel } from './FileMark';
import { NearBox } from '../parts/nearView';
import { useOpenTargetMenuItems } from './OpenTargetMenu';
import { ReviewBands } from './ReviewBands';
import { Severity, severityLabel } from './Severity';
import { ReviewGap } from './ReviewGap';
import { ReviewLine } from './ReviewLine';
import { CheckSign } from '../parts/Checkbox';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Text } from '../parts/Text';
import { useDiffSyntax } from '../parts/useSyntaxLines';
import { useReviewActions, type LineSelection, type ReviewLanding, type ReviewModel } from './useReviewModel';
import type { GuideRun } from '../model/reviewWalkthrough';

/** A run of one block's rows shown on its own, by line identity (`diffLineId`), under its caption. */
export interface ReviewFileSegment {
  blockId: string;
  /** The run's first and last lines. */
  start: string;
  end: string;
  /** What the run is: a key change with its caption, or where it stands. */
  label: GuideRun['label'];
}

interface ReviewFileUnitProps {
  file: ChangedFile;
  /** Folded to its head; what asks for something stays as one row each. */
  collapsed: boolean;
  /** Marked viewed; absent where nothing is marked, as on a commit. */
  viewed?: boolean;
  /** Open findings anywhere in the file: in words on its head, and a row each while it is collapsed. */
  findings: readonly ReviewFindingView[];
  /** Open discussions anywhere in the file: a row each while it is collapsed. */
  discussions: readonly DiscussionView[];
  anchors: ReviewAnchors;
  wholeFile: WholeFileState;
  /** The composer's place, while it is in this file. */
  composer?: string;
  /** The comment being edited, while it is in this file. */
  editing?: string;
  /** The gutter's choice, while it is in this file. */
  selection?: LineSelection;
  canComment: boolean;
  /** The removed lines are the reviewed code's, not the base's, so they take no comments. */
  exactChanges: boolean;
  /** The checkout the file opens from; absent for an earlier capture. */
  worktree?: Pick<WorktreeRecord, 'id' | 'taskId'>;
  /** The file's menu offers Ask about it. */
  askable?: boolean;
  /** It can be put back to what it is compared with, whole or change by change. `revertHeld`: why that waits. */
  reverts?: boolean;
  revertHeld?: string;
  /** A new file read as plain code: every line is added, which the head's New says once. */
  plain?: boolean;
  /** These runs, in this order, instead of every block. */
  segments?: readonly ReviewFileSegment[];
  /** A gap-style row after the runs that opens what they leave out, such as "3 more changes". */
  more?: { label: string; onOpen(): void };
  /** Whether the file is shown alone; absent, the head has no full-screen control. */
  fullScreen?: boolean;
  /** Another file is shown alone. */
  hidden?: boolean;
  /** Its rows stay in the document wherever it is: the file being read, shown alone, or written on. */
  keepRendered?: boolean;
  /** Where the last move landed, while it is in this file. */
  landed?: ReviewLanding;
}

const NO_FEEDBACK: readonly never[] = [];

/**
 * What a file unit reads from the model, the same in the Guide and the Diff. An
 * earlier capture and a commit are not the code now: nothing is marked viewed,
 * opened in the checkout or asked about on them.
 */
export function fileUnitProps(model: ReviewModel, entry: OrderedReviewFile) {
  const { id } = entry.file;
  const { commentDraft, selection, props } = model;
  return {
    file: entry.file,
    collapsed: model.isCollapsed(entry),
    viewed: model.history || entry.leftOut ? undefined : model.viewedIds.has(id),
    findings: model.openFindingsByFile.get(id) ?? NO_FEEDBACK,
    discussions: model.openDiscussionsByFile.get(id) ?? NO_FEEDBACK,
    anchors: model.anchors,
    wholeFile: model.wholeFile(id),
    composer: commentDraft && !commentDraft.editingId && commentDraft.fileId === id ? commentDraft.key : undefined,
    editing: commentDraft?.editingId && commentDraft.path === entry.file.path ? commentDraft.editingId : undefined,
    selection: selection?.fileId === id ? selection : undefined,
    canComment: model.canComment,
    exactChanges: model.exactChanges,
    worktree: props.historical ? undefined : props.worktree,
    askable: Boolean(props.onAskAboutFile) && !props.historical && !model.history,
    reverts: model.reverts,
    ...(model.revertHeld ? { revertHeld: model.revertHeld } : {}),
    keepRendered: model.activeFileId === id || model.focusedFile === id || selection?.fileId === id ||
      Boolean(commentDraft && (commentDraft.fileId === id || commentDraft.path === entry.file.path)),
    landed: model.landed?.fileId === id ? model.landed : undefined
  } satisfies Partial<ReviewFileUnitProps>;
}

/**
 * A file of the change: a sticky head at table-row scale over its rows, with
 * what is said about it where it belongs. A viewed or generated file starts
 * collapsed, but its open findings and discussions stay as one-line rows:
 * Viewed never hides them. It renders again only when its own inputs change.
 */
export const ReviewFileUnit = memo(function ReviewFileUnit(props: ReviewFileUnitProps) {
  const { file, collapsed, viewed, findings, discussions, anchors, composer, selection, fullScreen } = props;
  const actions = useReviewActions();
  const fileKey = `file:${file.id}`;
  const top = {
    findings: anchors.findings.byFile.get(file.id),
    discussions: anchors.discussions.byFile.get(file.id),
    comments: anchors.comments.byFile.get(file.id)
  };
  const blockRows = (block: Block, segment?: ReviewFileSegment) => (
    <ReviewRows
      file={file}
      block={block}
      segment={segment}
      anchors={anchors}
      composer={composer}
      editing={props.editing}
      selection={selection?.blockId === block.id ? selection : undefined}
      canComment={props.canComment}
      exactChanges={props.exactChanges}
      plain={props.plain}
      landed={props.landed}
      reverts={Boolean(props.reverts) && !props.plain && revertsChanges(file, block)}
      held={Boolean(props.revertHeld)}
    />
  );
  const remarks = [
    ...findings.map((finding) => <Row key={finding.id} lead={<Severity finding={finding} />} name={finding.title} onPress={() => actions.showFinding(finding.id)} />),
    ...discussions.map((discussion) => <Row key={discussion.id} lead={<Text role="note">{discussionAuthor(discussion) ?? 'Unknown'}</Text>} name={discussionSummary(discussion)} onPress={() => actions.showDiscussion(discussion.id)} />)
  ];
  const status = fileStatusLabel(file)?.toLowerCase();
  return (
    <DiffFile
      id={file.id}
      path={file.path}
      state={status}
      from={file.oldPath}
      sign={<FileMark file={file} />}
      additions={file.additions}
      deletions={file.deletions}
      open={!collapsed}
      onOpen={(all) => actions.toggleCollapsed(file.id, all)}
      full={fullScreen}
      hidden={props.hidden}
      onContextMenu={(event) => actions.openPathMenu(file.path, event)}
      rest={remarks.length ? <List>{remarks}</List> : null}
      notes={<>
        {file.invisibleCharacters ? <Text role="note" tone="waiting">Invisible characters</Text> : null}
        {findings.length ? <Text role="note" tone={findings.some(isBlockingFinding) ? 'failed' : 'quiet'}>{findingWords(findings)}</Text> : null}
      </>}
      steps={<>
        {viewed === undefined ? null : <CheckSign label="Viewed" shortcut="V" checked={viewed} onChange={() => actions.setFileViewed(file.id, !viewed)} />}
        <FileMenu file={file} worktree={props.worktree} canComment={props.canComment} askable={Boolean(props.askable)} wholeFile={props.wholeFile} reverts={Boolean(props.reverts)} revertHeld={props.revertHeld} />
        {/* The head's Expand and Collapse are the chevron's, so this control names full screen. */}
        {fullScreen === undefined ? null : (
          <ExpandToggle expanded={fullScreen} labels={{ expand: `Show ${file.path} full screen`, collapse: 'Exit full screen' }}
            onToggle={(animate) => actions.showFullScreen(fullScreen ? undefined : file.id, animate)}
          />
        )}
      </>}
    >
      {/* Only a file near the view, or one kept, has its rows in the document; another holds their place. */}
      <NearBox keep={props.keepRendered} content={props.segments ?? file} estimate={() => estimatedHeight(file, props.segments)}>
        {() => (
          <>
            {top.findings || top.discussions || top.comments || composer === fileKey ? <ReviewBands place="file" at={fileKey} file={file} {...top} /> : null}
            {props.segments ? props.segments.map((segment) => {
              const block = file.blocks.find((candidate) => candidate.id === segment.blockId);
              if (!block) return null;
              const { label } = segment;
              return label.kind === 'place'
                ? <DiffBlock key={`${segment.blockId}:${segment.start}`}><DiffGap words={label.lines} heading={label.heading} />{blockRows(block, segment)}</DiffBlock>
                : <DiffBlock key={`${segment.blockId}:${segment.start}`} words={label.caption} symbol={label.symbol}>{blockRows(block, segment)}</DiffBlock>;
            }) : file.blocks.map((block) => (
              <DiffBlock key={block.id} name={file.blocks.length > 1 ? block.label : undefined}>{blockRows(block)}</DiffBlock>
            ))}
            {props.more ? <DiffGap words={props.more.label} onPress={props.more.onOpen} /> : null}
          </>
        )}
      </NearBox>
    </DiffFile>
  );
});

/** A line's least height, and a gap row's (`--lh-code`, `--h-row-dense`): a first guess until rows have rendered. */
const LINE_HEIGHT = 18;
const GAP_HEIGHT = 28;
/** Rows render in runs of this many, so one long file is only in the document where it is read. */
const RUN_ROWS = 50;

/** The height rows have at least, before they have rendered once. */
function rowsHeight(rows: readonly ReviewDiffRow[]): number {
  let height = 0;
  for (const row of rows) height += row.kind === 'line' ? LINE_HEIGHT : GAP_HEIGHT;
  return height;
}

/** The height a body has at least, from its rows, before it has rendered once. */
function estimatedHeight(file: ChangedFile, segments?: readonly ReviewFileSegment[]): number {
  let height = 0;
  for (const block of file.blocks) {
    const rows = buildReviewDiffRows(block.lines);
    if (!segments) { height += rowsHeight(rows); continue; }
    for (const segment of segments) {
      const range = segment.blockId === block.id ? reviewRowRange(rows, segment.start, segment.end) : undefined;
      if (range) height += rowsHeight(rows.slice(range.from, range.to + 1));
    }
  }
  return height;
}

/**
 * The rows of one block, or of one run of it, with each row's bands under it.
 * Unchanged lines between hunks are gap rows; the range chosen in the gutter is
 * found once per render. The whole block is coloured, so a run shown on its own
 * reads a comment or string opened above it. Rows render in runs; a run away
 * from the view holds their place, unless it holds the composer, the comment
 * being edited, the range chosen in the gutter or the row a move landed on.
 */
const ReviewRows = memo(function ReviewRows({ file, block, segment, anchors, composer, editing, selection, canComment, exactChanges, plain, landed, reverts, held }: {
  file: ChangedFile;
  block: Block;
  segment?: ReviewFileSegment;
  anchors: ReviewAnchors;
  composer?: string;
  editing?: string;
  selection?: LineSelection;
  canComment: boolean;
  exactChanges: boolean;
  plain?: boolean;
  landed?: ReviewLanding;
  /** Each change offers to be reverted over its lines, or waits (`held`). */
  reverts: boolean;
  held: boolean;
}) {
  const actions = useReviewActions();
  const syntax = useDiffSyntax(file.path, block.lines, file.oldPath);
  const rows = buildReviewDiffRows(block.lines);
  const range = segment ? reviewRowRange(rows, segment.start, segment.end) : { from: 0, to: rows.length - 1 };
  if (!range) return null;
  const chosen = selection ? selectionRange(block, selection) : undefined;
  const isChosen = (index: number) => Boolean(chosen && index >= chosen.start && index <= chosen.end);
  const anchorOf = fileLineAnchor(file.path);
  const marks = landed?.marks ? new Set(landed.marks) : undefined;
  // The rows that keep their run in the document wherever the view is.
  const holding = composer !== undefined || editing !== undefined || landed?.row !== undefined;
  const holds = (key: string) => key === composer || key === landed?.row ||
    Boolean(editing && anchors.comments.byLine.get(key)?.some((comment) => comment.id === editing));
  const shown = rows.slice(range.from, range.to + 1);
  /** The step that reverts the change that a row leads into. */
  const backOf = (raw: string) => {
    const hunk = reverts && !held ? hunkRanges(raw) : undefined;
    return hunk ? <Button label="Revert this change" onPress={() => actions.revert(file.id, block.id, hunk)}>Revert</Button> : null;
  };
  // A change at the start of the file has no lines over it, so its row says where it stands.
  const first = reverts && range.from === 0 && shown[0]?.kind === 'line' ? block.lines.find((line) => line.kind === 'hunk')?.content : undefined;
  const rowAt = (row: ReviewDiffRow, offset: number) => {
    if (row.kind === 'gap') {
      if (row.hidden === 0 && !row.heading && !(reverts && range.from + offset === 0)) return null;
      // Keyed by the hunk it leads into, so it keeps focus while lines open above it.
      return <ReviewGap key={`gap-${row.reveal ? row.raw : range.from + offset}`} row={row} end={backOf(row.raw)} onReveal={(from, to) => actions.revealLines(block.id, from, to)} />;
    }
    const { line, index } = row;
    const key = lineAnchorKey(file.id, block.id, line, index);
    const findings = anchors.findings.byLine.get(key);
    const discussions = anchors.discussions.byLine.get(key);
    const comments = anchors.comments.byLine.get(key);
    const number = line.kind === 'deletion' ? line.oldLine : line.newLine;
    const commentable = canComment && number !== undefined && !(exactChanges && line.kind === 'deletion');
    const place = linePlace(anchorOf, line);
    return (
      <ReviewLine
          key={key}
          path={file.path}
          fileId={file.id}
          blockId={block.id}
          line={line}
          index={index}
          place={place}
          selected={isChosen(index)}
          marked={Boolean(place && marks?.has(place))}
          commentable={commentable}
          plain={plain}
          tokens={syntax[index]}
      >
        {findings || discussions || comments || composer === key
          ? <ReviewBands place="line" at={key} file={file} row={{ blockId: block.id, index, commentable }}
            findings={findings} discussions={discussions} comments={comments} />
          : null}
      </ReviewLine>
    );
  };
  const runs: ReviewDiffRow[][] = [];
  for (let start = 0; start < shown.length; start += RUN_ROWS) runs.push(shown.slice(start, start + RUN_ROWS));
  const lines = runs.map((run, part) => {
    const keep = run.some((row) => row.kind === 'line' && (isChosen(row.index) ||
      (holding && holds(lineAnchorKey(file.id, block.id, row.line, row.index)))));
    return (
      <NearBox key={part} keep={keep} content={segment ?? block} part={part} estimate={() => rowsHeight(run)}>
        {() => run.map((row, offset) => rowAt(row, part * RUN_ROWS + offset))}
      </NearBox>
    );
  });
  return first ? <><DiffGap words="Start of the file" end={backOf(first)} />{lines}</> : lines;
});

/** A file's "…" menu: comment on the whole file, ask about it, read it whole, then where it opens, and last the step that puts it back. */
function FileMenu({ file, worktree, canComment, askable, wholeFile, reverts, revertHeld }: {
  file: ChangedFile;
  worktree?: Pick<WorktreeRecord, 'id' | 'taskId'>;
  canComment: boolean;
  askable: boolean;
  wholeFile: WholeFileState;
  reverts: boolean;
  revertHeld?: string | undefined;
}) {
  const actions = useReviewActions();
  const [open, setOpen] = useState(false);
  const target = worktree ? { type: 'worktreeFile' as const, taskId: worktree.taskId, worktreeId: worktree.id, relativePath: file.path } : undefined;
  const openTargetItems = useOpenTargetMenuItems(target, open, actions.notifyError);
  const whole: MenuItem | undefined = wholeFile.kind === 'unavailable'
    ? { id: 'whole-file', label: 'Show whole file', disabled: true, disabledReason: wholeFile.reason }
    : wholeFile.kind === 'partial' ? { id: 'whole-file', label: 'Show whole file', onSelect: () => actions.setWholeFile(file.id, true) }
      : wholeFile.kind === 'whole' ? { id: 'whole-file', label: 'Show changes only', onSelect: () => actions.setWholeFile(file.id, false) }
        : undefined;
  const items: MenuItem[] = [
    ...(canComment ? [{ id: 'comment', label: 'Comment on file', onSelect: () => actions.commentOnFile(file.id) }] : []),
    ...(askable ? [{ id: 'ask', label: 'Ask about this file', onSelect: () => actions.askAboutFile(file.id) }] : []),
    ...(whole ? [whole] : []),
    ...openTargetItems.map((item, index) => (index === 0 && (canComment || askable || whole) ? { ...item, separated: true } : item)),
    ...(reverts ? [{ id: 'revert', label: 'Revert file', separated: true, ...(revertHeld ? { disabled: true, disabledReason: revertHeld } : {}), onSelect: () => actions.revert(file.id) }] : [])
  ];
  if (!items.length) return null;
  return (
    <Menu
      label={`Options for ${file.path}`}
      tooltip="File options"
      side="bottom"
      open={open}
      onOpenChange={setOpen}
      items={items}
    />
  );
}

/** Open findings in words, most severe first: "1 major, 2 minor". */
function findingWords(findings: readonly ReviewFindingView[]): string {
  const counts = new Map<string, number>();
  for (const finding of findings) counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1);
  return (['BLOCKER', 'MAJOR', 'MINOR', 'NIT'] as const)
    .filter((severity) => counts.has(severity))
    .map((severity) => `${counts.get(severity)} ${severityLabel({ severity }).toLowerCase()}`)
    .join(', ');
}
