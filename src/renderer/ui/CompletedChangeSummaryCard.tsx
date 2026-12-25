import { useMemo, useRef } from 'react';
import { FilePlus2 } from 'lucide-react';
import type {
  ArtifactDescriptor,
  GitSnapshotRecord,
  RunRecord
} from '../../shared/contracts';
import {
  buildCompletedChangeSummary,
  hasNewerGitEvidence,
  runChangedNothing,
  selectCompletedRunChangeSnapshot,
  type CompletedChangeFile,
  type CompletedChangeSummary
} from '../model/completedChangeSummary';
import { DiffStat } from './DiffStat';
import { DisclosureChevron } from './DisclosureChevron';
import { Bone, RowsSkeleton, Skeleton } from './Skeleton';
import { useDiffArtifact } from './useDiffArtifact';
import { plural, pluralize } from '../model/formatting';

interface CompletedChangeSummaryPanelProps {
  run?: RunRecord;
  capturePending?: boolean;
  compact?: boolean;
  /** Only how many files the run's capture changed, as a turn read as one row says it. */
  count?: boolean;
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
  compact = false,
  count = false,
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

  if (count) {
    return captureStatus === 'CAPTURED' && summary ? <span className="tm-changes__count">{pluralize(summary.fileCount, 'file')} changed</span>
      : captureStatus === 'TURN_UNCHANGED' ? <span className="tm-changes__count">{TURN_UNCHANGED_WORDS}</span>
      : captureStatus === 'NO_CHANGES' ? <span className="tm-changes__count">No file changes</span> : null;
  }
  return (
    <CompletedChangeSummaryCard
      compact={compact}
      summary={summary}
      captureStatus={captureStatus}
      {...(diff.away ? { away: diff.away } : {})}
      snapshot={snapshot}
      incomplete={completeness === 'INCOMPLETE'}
      historical={snapshot ? hasNewerGitEvidence(snapshot, gitSnapshots) : false}
      onViewDiff={snapshot && onViewDiff ? () => onViewDiff(snapshot.id) : undefined}
    />
  );
}

export function CompletedChangeSummaryCard({
  compact = false,
  summary,
  captureStatus,
  away,
  snapshot,
  incomplete = false,
  historical = false,
  onViewDiff
}: {
  compact?: boolean;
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
  if (compact) {
    if (captureStatus === 'NOT_CAPTURED') return null;
    // A finished run that changed nothing is worth saying, not an empty list.
    if (captureStatus === 'TURN_UNCHANGED') return <p className="tm-changes__none">{TURN_UNCHANGED_WORDS}</p>;
    if (captureStatus === 'NO_CHANGES') return <p className="tm-changes__none">No file changes</p>;
    if (!summary) return <CaptureStatusMessage status={captureStatus} incomplete={incomplete} away={away} />;
    const note = [
      historical ? 'Changed since' : undefined,
      incomplete ? 'Incomplete' : undefined
    ].filter(Boolean).join(', ');
    return <section className="tm-changes" aria-label="Changed files">
      <header className="tm-changes__head">
        <FilePlus2 size={13} aria-hidden="true" />
        <span className="tm-changes__title">{pluralize(summary.fileCount, 'file')} changed</span>
        {/* One file's row already carries its counts. */}
        {summary.fileCount > 1 ? <DiffStat additions={summary.additions} deletions={summary.deletions} /> : null}
        {note ? <span className="tm-changes__note" title={historical
          ? snapshot ? `As of ${formatCaptureTime(snapshot.capturedAt)}` : undefined
          : undefined}>{note}</span> : null}
        {onViewDiff ? <button type="button" className="tm-osection__link tm-changes__action" onClick={onViewDiff}>View diff</button> : null}
      </header>
      <div className="tm-changes__files">
        {summary.previewFiles.map((file) => <ChangeFileRow key={file.path} file={file} />)}
        {summary.hiddenFileCount > 0 ? <details className="tm-changes__more">
          <summary>Show {summary.hiddenFileCount} more {plural(summary.hiddenFileCount, 'file')}<DisclosureChevron /></summary>
          {summary.hiddenFiles.map((file) => <ChangeFileRow key={file.path} file={file} />)}
        </details> : null}
      </div>
    </section>;
  }
  const title =
    incomplete && summary
      ? `At least ${pluralize(summary.fileCount, 'file')} changed`
      : summary?.title ?? 'Changes';

  return (
    <section className="tm-change-summary" aria-label="Changes">
      <div className="tm-change-summary__head">
        <span className="tm-change-summary__icon" aria-hidden="true">
          <FilePlus2 size={16} />
        </span>
        <div className="tm-change-summary__title">
          <h3>{title}</h3>
          {summary ? (
            <DiffStat additions={summary.additions} deletions={summary.deletions} />
          ) : null}
        </div>
        {onViewDiff ? (
          <button type="button" className="outline-button" onClick={onViewDiff}>
            View diff
          </button>
        ) : null}
      </div>
      {snapshot ? (
        <p className="tm-change-summary__capture">
          {snapshot.headSha ? <span title={snapshot.headSha}>Commit {snapshot.headSha.slice(0, 7)}</span> : null}
          <time dateTime={snapshot.capturedAt}>{formatCaptureTime(snapshot.capturedAt)}</time>
        </p>
      ) : null}
      {historical ? (
        <p className="tm-change-summary__notice">
          The files changed since.
        </p>
      ) : null}
      {incomplete ? (
        <p className="tm-change-summary__notice">
          Some changes could not be read. Other files may have changed too.
        </p>
      ) : null}
      {summary ? (
        <div className="tm-change-summary__files">
          {summary.previewFiles.map((file) => (
            <ChangeFileRow key={file.path} file={file} />
          ))}
          {summary.hiddenFileCount > 0 ? (
            <details className="tm-change-summary__more">
              <summary>
                Show {summary.hiddenFileCount} more {plural(summary.hiddenFileCount, 'file')}
                <DisclosureChevron className="tm-change-summary__chevron" />
              </summary>
              <div>
                {summary.hiddenFiles.map((file) => (
                  <ChangeFileRow key={file.path} file={file} />
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : (
        <CaptureStatusMessage status={captureStatus} incomplete={incomplete} away={away} />
      )}
    </section>
  );
}

/** The changed files while they are read, which their column's next parts wait for. */
function ChangesSkeleton() {
  return <div className="tm-changes" aria-busy="true" data-reading=""><Skeleton>
    <div className="tm-changes__head" aria-hidden="true"><Bone size="short" /></div>
    <RowsSkeleton row="tm-change-summary__file" rows={1} />
  </Skeleton></div>;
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
    <p className="tm-change-summary__empty" role="status" aria-live="polite">
      {message}
    </p>
  );
}

function ChangeFileRow({ file }: { file: CompletedChangeFile }) {
  const slash = file.path.lastIndexOf('/');
  const dir = slash >= 0 ? file.path.slice(0, slash + 1) : '';
  const base = slash >= 0 ? file.path.slice(slash + 1) : file.path;
  return (
    <div className="tm-change-summary__file" title={file.path}>
      <span
        className="tm-change-summary__status"
        aria-label={file.status}
      >
        {file.status[0].toUpperCase()}
      </span>
      <span className="tm-change-summary__path">
        {dir ? <span className="tm-change-summary__dir">{dir}</span> : null}
        <span className="tm-change-summary__base">{base}</span>
      </span>
      <DiffStat additions={file.additions} deletions={file.deletions} />
    </div>
  );
}

/** Lines added and removed; a side with nothing to count is left out. */
function formatCaptureTime(value: string): string {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString();
}
