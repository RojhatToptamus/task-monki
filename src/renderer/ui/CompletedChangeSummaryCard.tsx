import { useMemo, useRef } from 'react';
import type {
  ArtifactDescriptor,
  GitSnapshotRecord,
  RunRecord
} from '../../shared/contracts';
import {
  buildCompletedChangeSummary,
  filesChangedSince,
  runChangedNothing,
  selectCompletedRunChangeSnapshot,
  type CompletedChangeFile,
  type CompletedChangeSummary
} from '../model/completedChangeSummary';
import { Button } from '../parts/Button';
import { DiffStat } from '../parts/Diff';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Bone, Skeleton } from '../parts/Skeleton';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { useDiffArtifact } from './useDiffArtifact';
import { plural, pluralize } from '../model/formatting';
import { Section } from '../parts/Section';
import { Empty } from '../parts/Empty';
import { Disclosure } from '../parts/Disclosure';

interface CompletedChangeSummaryPanelProps {
  run?: RunRecord;
  capturePending?: boolean;
  gitSnapshots: GitSnapshotRecord[];
  artifacts: ArtifactDescriptor[];
  /** Absent where the diff cannot be opened from here. */
  onViewDiff?(snapshotId: string): void;
}

type CaptureStatus =
  | 'LOADING'
  | 'CAPTURE_PENDING'
  | 'NOT_CAPTURED'
  | 'DIFF_UNAVAILABLE'
  | 'AWAY'
  | 'READ_FAILED'
  | 'NO_CHANGES'
  | 'TURN_UNCHANGED'
  | 'UNINTERPRETABLE'
  | 'CAPTURED';

/**
 * A run that left the worktree as it found it. Said of the turn: the worktree may still hold earlier
 * changes, which the task's Tree line counts.
 */
const TURN_UNCHANGED_WORDS = 'No file changes this turn';

export function CompletedChangeSummaryPanel({
  run,
  capturePending = false,
  gitSnapshots,
  artifacts,
  onViewDiff
}: CompletedChangeSummaryPanelProps) {
  const snapshot = useMemo(
    () => selectCompletedRunChangeSnapshot(run, gitSnapshots),
    [run, gitSnapshots]
  );
  const diff = useDiffArtifact(snapshot?.diffArtifactId, artifacts);
  // While a newer capture of the same run is read, what the last one held stays.
  const last = useRef<{ runId: string | undefined; inspection: typeof diff.inspection }>(undefined);
  if (snapshot && !diff.missing && !diff.loading && !diff.error) last.current = { runId: run?.id, inspection: diff.inspection };
  const inspection = diff.loading && last.current && last.current.runId === run?.id ? last.current.inspection : diff.loading ? undefined : diff.inspection;
  const loaded = !diff.missing && !diff.error && inspection !== undefined;
  const summary = useMemo(
    () => (loaded ? buildCompletedChangeSummary(inspection.files) : undefined),
    [loaded, inspection]
  );
  const completeness = loaded ? inspection.completeness : undefined;

  if (!run || run.status !== 'COMPLETED') {
    return null;
  }

  let captureStatus: CaptureStatus = 'LOADING';
  // A run that changed nothing says so, rather than listing the work that was there before it.
  if (snapshot && runChangedNothing(run, gitSnapshots)) {
    captureStatus = 'TURN_UNCHANGED';
  } else if (!snapshot && capturePending) {
    captureStatus = 'CAPTURE_PENDING';
  } else if (!snapshot) {
    captureStatus = 'NOT_CAPTURED';
  } else if (diff.missing) {
    captureStatus = 'DIFF_UNAVAILABLE';
  } else if (diff.away) {
    captureStatus = 'AWAY';
  } else if (diff.error) {
    captureStatus = 'READ_FAILED';
  } else if (completeness === 'UNINTERPRETABLE') {
    captureStatus = 'UNINTERPRETABLE';
  } else if (summary) {
    captureStatus = 'CAPTURED';
  } else if (loaded) {
    captureStatus = 'NO_CHANGES';
  }

  return (
    <CompletedChangeSummaryCard
      summary={summary}
      captureStatus={captureStatus}
      {...(diff.away ? { away: diff.away } : {})}
      snapshot={snapshot}
      incomplete={completeness === 'INCOMPLETE'}
      historical={snapshot ? filesChangedSince(snapshot, gitSnapshots) : false}
      onViewDiff={snapshot && onViewDiff ? () => onViewDiff(snapshot.id) : undefined}
    />
  );
}

export function CompletedChangeSummaryCard({
  summary,
  captureStatus,
  away,
  snapshot,
  incomplete = false,
  historical = false,
  onViewDiff
}: {
  summary?: CompletedChangeSummary;
  captureStatus: CaptureStatus;
  /** Why the diff waits: its runner's away words. */
  away?: string;
  snapshot?: GitSnapshotRecord;
  incomplete?: boolean;
  historical?: boolean;
  onViewDiff?(): void;
}) {
  if (captureStatus === 'LOADING') return <ChangesSkeleton />;
  if (captureStatus === 'NOT_CAPTURED') return null;
  // A finished run that changed nothing is worth saying, not an empty list.
  if (captureStatus === 'TURN_UNCHANGED') return <Empty>{TURN_UNCHANGED_WORDS}</Empty>;
  if (captureStatus === 'NO_CHANGES') return <Empty>No file changes</Empty>;
  if (!summary) return <CaptureStatusMessage status={captureStatus} incomplete={incomplete} away={away} />;
  const note = [historical ? 'Changed again after this turn' : undefined, incomplete ? 'Incomplete' : undefined].filter(Boolean).join(', ');
  return (
    <Section title={`${pluralize(summary.fileCount, 'file')} changed`} steps={<>
      {/* One file's row already carries its counts. */}
      {summary.fileCount > 1 ? <DiffStat additions={summary.additions} deletions={summary.deletions} /> : null}
      {note ? <Text role="note" title={historical && snapshot ? `As of ${formatCaptureTime(snapshot.capturedAt)}` : undefined}>{note}</Text> : null}
      {onViewDiff ? <Button onPress={onViewDiff}>View diff</Button> : null}
    </>}>
      <ChangedFiles files={summary.previewFiles} />
      {summary.hiddenFileCount > 0 ? <Disclosure label={`Show ${summary.hiddenFileCount} more ${plural(summary.hiddenFileCount, 'file')}`}>
        <ChangedFiles files={summary.hiddenFiles} />
      </Disclosure> : null}
    </Section>
  );
}

/** The changed files while they are read, which their column's next parts wait for. */
function ChangesSkeleton() {
  return <Skeleton open><Stack gap="items"><Bone size="short" /><Bone size="medium" /></Stack></Skeleton>;
}

function CaptureStatusMessage({
  status,
  incomplete,
  away
}: {
  status: CaptureStatus;
  incomplete: boolean;
  away?: string;
}) {
  let message = 'No file changes';
  if (status === 'TURN_UNCHANGED') {
    message = TURN_UNCHANGED_WORDS;
  } else if (status === 'AWAY' && away) {
    message = away;
  } else if (incomplete) {
    message = 'The changes could not be read.';
  } else if (status === 'CAPTURE_PENDING') {
    message = 'Reading the changes…';
  } else if (status === 'NOT_CAPTURED') {
    message = 'The changes were not read.';
  } else if (status === 'DIFF_UNAVAILABLE') {
    message =
      'The changes could not be read.';
  } else if (status === 'READ_FAILED') {
    message = 'The changes could not be read.';
  } else if (status === 'UNINTERPRETABLE') {
    message = 'The changes could not be read.';
  }

  return (
    <Empty>{message}</Empty>
  );
}

/** Each file by what happened to it, its path with the name in the stronger ink, and its counts. */
function ChangedFiles({ files }: { files: readonly CompletedChangeFile[] }) {
  return (
    <List>
      {files.map((file) => {
        const name = file.path.lastIndexOf('/') + 1;
        return <Row key={file.path} code lead={<Text role="note" title={file.status}>{file.status[0]!.toUpperCase()}</Text>}
          name={<Text title={file.path}><Text tone="quiet">{file.path.slice(0, name)}</Text>{file.path.slice(name)}</Text>}
          end={<DiffStat additions={file.additions} deletions={file.deletions} />} />;
      })}
    </List>
  );
}

function formatCaptureTime(value: string): string {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString();
}
