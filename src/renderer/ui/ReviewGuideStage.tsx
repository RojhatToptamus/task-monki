import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DiffFile } from '../model/diffEvidence';
import { pluralize } from '../model/formatting';
import { stageProgress, type GuideFile, type GuideRun, type GuideStage } from '../model/reviewWalkthrough';
import type { OrderedReviewFile } from '../model/reviewOrder';
import { DiffFiles } from '../parts/Diff';
import { Disclosure } from '../parts/Disclosure';
import { IconButton } from '../parts/IconButton';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Menu, type MenuItem } from '../parts/Menu';
import { Only, Stage, StageLine } from '../parts/Columns';
import { Quote } from '../parts/Quote';
import { Row } from '../parts/Row';
import { Text } from '../parts/Text';
import { GeneralBands } from './ReviewBands';
import { ReviewFileRow } from './ReviewFileRow';
import { ReviewFileUnit, fileUnitProps, type ReviewFileSegment } from './ReviewFileUnit';
import { GuideAttentionList, GuideExplanation, GuideInlines, guideByline } from './ReviewGuideParts';
import type { ReviewModel } from './useReviewModel';

/** A stage lists this many files at most; the rest are one row, "N more files", which never grows the column. */
const LISTED_FILES = 10;

/** What a stage's parts share: the files by id with their place in the reading order, and what is said about each. */
export interface GuideScope {
  model: ReviewModel;
  entries: ReadonlyMap<string, OrderedReviewFile>;
  notes: ReadonlyMap<string, { count: number; blocking: boolean }>;
}

/**
 * One stage: a sticky column with the intent's title, its place among the
 * stages (the menu of stages), the explanation with its terms, what deserves
 * attention and the stage's files; beside it, the code of the files that hold
 * its key changes or open feedback, then the rest behind one row. Stacked, the
 * column is a block above the code, and a line holds the stage and the file
 * being read once the block has scrolled away.
 * A one-intent change is one stage: the account and the summary lead it, and
 * it needs no title, counter or list of one file.
 */
export function GuideStageSection({ scope, stage, count }: { scope: GuideScope; stage: GuideStage; count: number }) {
  const { model } = scope;
  const { actions, guide } = model;
  const single = count === 1;
  const wordsRef = useRef<HTMLDivElement>(null);
  const files = !single || stage.files.length > 1 ? <Only when="beside"><GuideFileList scope={scope} stage={stage} /></Only> : null;
  const told = <>
    {stage.explanation.length ? <GuideExplanation spans={stage.explanation} actions={actions} /> : null}
    {stage.attention.length ? <GuideAttentionList items={stage.attention} actions={actions} /> : null}
    {files}
  </>;
  return (
    <Stage id={stage.section} wordsRef={wordsRef} {...(single ? { label: 'Walkthrough', place: guideByline(guide.author) } : {
      title: stage.title,
      steps: model.props.onAskAboutStage ? <IconButton icon="side-chat" label="Ask about this intent" onPress={() => actions.askAboutStage(stage.section)} /> : null,
      line: <GuideStageLine model={model} stage={stage} count={count} block={wordsRef} />
    })}
      words={single ? <><Quote><Text tone="quiet"><GuideInlines parts={guide.model!.summary} /></Text></Quote>{told}</> : <>
        <Line tools><StageMenu model={model} stage={stage} count={count} /><Only when="over"><FilesMenu model={model} stage={stage} /></Only></Line>
        {told}
      </>}>
      <DiffFiles numbers={model.gutterWidth}>
        {/* With no overview, what is said about the whole change leads the code. */}
        {single ? <GeneralBands findings={guide.outside.findings} discussions={guide.outside.discussions} /> : null}
        <GuideStageFiles scope={scope} stage={stage} />
      </DiffFiles>
    </Stage>
  );
}

/** The counter, "3/8": the menu of stages, each with its files viewed, the overview first. */
function StageMenu({ model, stage, count }: { model: ReviewModel; stage: GuideStage; count: number }) {
  const { actions } = model;
  const items: MenuItem[] = [
    { id: 'overview', lead: '', label: 'Overview', onSelect: () => actions.showStage('overview') },
    ...model.guide.model!.stages.map((candidate) => {
      const progress = stageProgress(candidate, model.viewedIds);
      return {
        id: String(candidate.section),
        lead: String(candidate.section + 1),
        label: candidate.title,
        meta: `${progress.viewed}/${progress.total}`,
        current: candidate === stage,
        separated: candidate.section === 0,
        onSelect: () => actions.showStage(candidate.section)
      };
    })
  ];
  return (
    <Menu
      look="chip"
      label={`Intent ${stage.section + 1} of ${count}`}
      side="bottom"
      align="start"
      wide
      trigger={`${stage.section + 1}/${count}`}
      items={items}
    />
  );
}

/** Stacked, the stage's files fold into a menu on its meta row: the file being read of them all. */
function FilesMenu({ model, stage }: { model: ReviewModel; stage: GuideStage }) {
  const { actions, activeFileId } = model;
  const position = stage.files.findIndex((file) => file.file.id === activeFileId);
  const label = position < 0 ? pluralize(stage.files.length, 'file') : `File ${position + 1} of ${stage.files.length}`;
  const items: MenuItem[] = stage.files.map(({ file }) => {
    const { folder, name } = pathParts(file);
    return { id: file.id, label: name, ...(folder ? { description: folder } : {}), current: file.id === activeFileId, onSelect: () => actions.showFile(file.id, { open: true }) };
  });
  return (
    <Menu
      look="chip"
      label={label}
      side="bottom"
      align="start"
      trigger={label}
      items={items}
    />
  );
}

/**
 * Every file of the stage as the navigator's rows, those the code shows first,
 * the file being read under the plane that slides. A file among the stage's
 * others opens them and goes there. Past the first few, one row for the rest,
 * which goes to them and holds the plane while one of them is read.
 */
function GuideFileList({ scope, stage }: { scope: GuideScope; stage: GuideStage }) {
  const { model, notes } = scope;
  const { actions, activeFileId } = model;
  const showFile = useCallback((fileId: string) => actions.showFile(fileId, { open: true }), [actions]);
  const files = [...stage.shown, ...stage.folded];
  const listed = files.slice(0, LISTED_FILES);
  const rest = files.slice(LISTED_FILES);
  const restCurrent = Boolean(activeFileId && rest.includes(activeFileId));
  const filesById = new Map(stage.files.map((file) => [file.file.id, file.file]));
  return (
    <List label="Files">
      {listed.map((fileId) => (
        <ReviewFileRow
          key={fileId}
          file={filesById.get(fileId)!}
          current={activeFileId === fileId}
          viewed={model.viewedIds.has(fileId)}
          feedback={notes.get(fileId)?.count ?? 0}
          blocking={notes.get(fileId)?.blocking ?? false}
          onSelect={showFile}
        />
      ))}
      {rest.length ? <Row name={pluralize(rest.length, 'more file')} current={restCurrent} onPress={() => showFile(rest[0]!)} /> : null}
    </List>
  );
}

/**
 * Over its code, a line holds the stage, its place and the file being read once
 * the stage's block has scrolled away. It takes no room in the flow, and the
 * file heads stick under it.
 */
function GuideStageLine({ model, stage, count, block }: { model: ReviewModel; stage: GuideStage; count: number; block: RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState(false);
  const { actions } = model;
  useEffect(() => {
    const element = block.current;
    const root = actions.scroller();
    if (!element || !root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setShown(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
    }, { root });
    observer.observe(element);
    return () => observer.disconnect();
  }, [actions, block]);
  const reading = stage.files.find((file) => file.file.id === model.activeFileId);
  return <StageLine shown={shown} name={stage.title} note={`${stage.section + 1}/${count}`} code={reading ? pathParts(reading.file).name : undefined} />;
}

/**
 * A stage's code: its shown files, then the rest behind one row that opens them
 * as folded files.
 */
function GuideStageFiles({ scope, stage }: { scope: GuideScope; stage: GuideStage }) {
  const { model } = scope;
  const open = model.guide.openGroups.has(stage.section);
  return (
    <>
      {stage.shown.map((fileId) => <GuideFileUnit key={fileId} scope={scope} fileId={fileId} />)}
      {stage.folded.length ? (
        <Disclosure label={pluralize(stage.folded.length, 'more file')} open={open} onToggle={() => model.actions.toggleStageFiles(stage.section)}>
          {open ? stage.folded.map((fileId) => <GuideFileUnit key={fileId} scope={scope} fileId={fileId} />) : null}
        </Disclosure>
      ) : null}
    </>
  );
}

/**
 * A file of the Guide: the Diff's own file unit. A shown file holds its key
 * changes first, then the lines open feedback is about, and one row for the
 * rest that opens below them, so nothing above moves. Before a walkthrough, and
 * among a stage's other files, it is the whole file, folded to its head.
 */
export function GuideFileUnit({ scope, fileId }: { scope: GuideScope; fileId: string }) {
  const { model, entries } = scope;
  const { actions } = model;
  const entry = entries.get(fileId);
  const guideFile: GuideFile | undefined = model.guide.model?.files.get(fileId)?.file;
  const moreOpen = model.guide.openMore.has(fileId);
  const segments = useMemo(() => (guideFile?.shown
    ? [...guideFile.runs.map((run) => segmentOf(run)), ...(moreOpen ? guideFile.rest.map((run) => segmentOf(run)) : [])]
    : undefined), [guideFile, moreOpen]);
  const more = useMemo(() => (guideFile?.shown && guideFile.more && !moreOpen ? {
    label: guideFile.more,
    onOpen: () => actions.openMoreChanges(fileId)
  } : undefined), [actions, fileId, guideFile, moreOpen]);
  if (!entry) return null;
  return <ReviewFileUnit {...fileUnitProps(model, entry)} plain={entry.file.status === 'added'} segments={segments} more={more} />;
}

function segmentOf(run: GuideRun): ReviewFileSegment {
  return { blockId: run.blockId, start: run.start, end: run.end, label: run.label };
}

function pathParts(file: DiffFile): { folder: string; name: string } {
  const at = file.path.lastIndexOf('/');
  return { folder: at < 0 ? '' : file.path.slice(0, at), name: file.path.slice(at + 1) };
}
