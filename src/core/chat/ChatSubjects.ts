import { randomUUID } from 'node:crypto';
import {
  effectiveReviewFindings,
  parsePullRequestFeedback,
  parseReviewWalkthrough,
  type TaskDetailSnapshot
} from '../../shared/contracts';
import type { AskSubject } from '../../shared/chat';
import type { AskSubjectContext } from '../../shared/promptTemplates';
import { UserFacingError } from '../../shared/userFacingError';
import { parseReviewedDiff, reviewedDiffExcerpt } from '../review/ReviewedDiff';

/** What a side question points at in the task, with the code or the words around it. */
export class ChatSubjects {
  constructor(private readonly readArtifact: (artifactId: string) => Promise<string>) {}

  async read(detail: TaskDetailSnapshot, subject: AskSubject): Promise<AskSubjectContext> {
    switch (subject.kind) {
      case 'FINDING': {
        const { finding, reviewedSnapshotId } = findingSubject(detail, subject);
        const snapshot = detail.gitSnapshots.find((candidate) => candidate.id === reviewedSnapshotId);
        const diff = finding.path ? await this.diffExcerpt(snapshot?.diffArtifactId, finding.path, finding.line) : undefined;
        return { kind: 'FINDING', finding, ...(diff ? { diff } : {}) };
      }
      case 'LINES':
      case 'FILE': {
        const line = subject.kind === 'LINES' && subject.side === 'NEW' ? subject.line : undefined;
        const diff = await this.diffExcerpt(latestCapture(detail)?.diffArtifactId, subject.path, line);
        return { ...subject, ...(diff ? { diff } : {}) };
      }
      case 'STAGE': {
        const { walkthrough, section } = await this.stageSubject(detail, subject);
        return { kind: 'STAGE', number: subject.section + 1, count: walkthrough.sections.length, section };
      }
      case 'THREAD': {
        const { feedback, discussion } = await this.threadSubject(detail, subject);
        return {
          kind: 'THREAD',
          provider: feedback.provider,
          discussion,
          ...(feedback.viewer ? { viewer: feedback.viewer } : {}),
          // Its authors cannot know this boundary, so their words cannot end their own quote.
          boundary: randomUUID()
        };
      }
    }
  }

  /** A stage names a section of the walkthrough the review gate shows, current or kept as earlier context. */
  private async stageSubject(detail: TaskDetailSnapshot, subject: Extract<AskSubject, { kind: 'STAGE' }>) {
    const stored = detail.task.projection.agentReview?.walkthrough;
    if (stored?.status !== 'STORED' || stored.reviewRunId !== subject.reviewRunId) {
      throw new UserFacingError('This walkthrough is no longer the task’s.');
    }
    const text = await this.readArtifact(stored.artifactId).catch(() => '');
    const walkthrough = parseReviewWalkthrough(text, stored.reviewRunId);
    const section = walkthrough?.sections[subject.section];
    if (!walkthrough || !section) throw new Error('This section is not part of the walkthrough.');
    return { walkthrough, section };
  }

  /** A thread names a discussion of the task's pull request, as last read. */
  private async threadSubject(detail: TaskDetailSnapshot, subject: Extract<AskSubject, { kind: 'THREAD' }>) {
    const rollup = detail.reviewRollups
      .filter((record) => record.iterationId === detail.task.currentIterationId)
      .sort((left, right) => left.observedAt.localeCompare(right.observedAt))
      .at(-1);
    const number = rollup?.pullRequestNumber;
    const text = rollup?.feedback ? await this.readArtifact(rollup.feedback.artifactId).catch(() => '') : '';
    const feedback = number === undefined ? undefined : parsePullRequestFeedback(text, number);
    const discussion = feedback?.discussions.find((candidate) => candidate.id === subject.discussionId);
    if (!feedback || !discussion) throw new UserFacingError('This discussion is no longer part of the pull request.');
    return { feedback, discussion };
  }

  private async diffExcerpt(artifactId: string | undefined, path: string, line?: number): Promise<string | undefined> {
    if (!artifactId) return undefined;
    const text = await this.readArtifact(artifactId).catch(() => '');
    const file = parseReviewedDiff(text).find((candidate) => candidate.path === path);
    return file ? reviewedDiffExcerpt(file, line) : undefined;
  }
}

/** Task Monki's latest Git capture of the task's current iteration. */
function latestCapture(detail: TaskDetailSnapshot) {
  return detail.gitSnapshots
    .filter((item) => item.iterationId === detail.task.currentIterationId)
    .sort((left, right) => left.capturedAt.localeCompare(right.capturedAt))
    .at(-1);
}

/** A finding subject names a finding of the task's current review, out of date or not. */
function findingSubject(detail: TaskDetailSnapshot, subject: Extract<AskSubject, { kind: 'FINDING' }>) {
  const gate = detail.task.projection.agentReview;
  if (!gate?.runId || gate.runId !== subject.reviewRunId) {
    throw new UserFacingError('This finding is no longer part of the task’s current review.');
  }
  const finding = effectiveReviewFindings(gate.result, gate.findingDecisions ?? [])
    .find((candidate) => candidate.id === subject.findingId);
  if (!finding) throw new Error('This finding is not part of the review.');
  return { finding, reviewedSnapshotId: gate.reviewedGitSnapshotId };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SUBJECT_TEXT_MAX_LENGTH = 1_000;
const SUBJECT_LINE_MAX = 10_000_000;

/**
 * A subject checked for shape; whether a finding, a walkthrough section or a thread
 * still exists is checked against the task.
 */
export function askSubject(value: unknown): AskSubject | undefined {
  if (value === undefined) return undefined;
  const invalid = () => new Error('Ask about a valid finding, section, file, thread or line range.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const record = value as Record<string, unknown>;
  const text = (key: string) => {
    const item = record[key];
    if (typeof item !== 'string' || !item.trim() || item.length > SUBJECT_TEXT_MAX_LENGTH || item.trim() !== item) throw invalid();
    return item;
  };
  const line = (key: string, required: boolean) => {
    const item = record[key];
    if (item === undefined && !required) return undefined;
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > SUBJECT_LINE_MAX) throw invalid();
    return item;
  };
  const uuid = (key: string) => {
    const item = text(key);
    if (!UUID.test(item)) throw invalid();
    return item;
  };
  if (record.kind === 'FINDING') {
    return { kind: 'FINDING', reviewRunId: uuid('reviewRunId'), findingId: text('findingId') };
  }
  if (record.kind === 'LINES') {
    if (record.side !== 'NEW' && record.side !== 'OLD') throw invalid();
    const start = line('line', true)!;
    const end = line('endLine', false);
    if (end !== undefined && end <= start) throw invalid();
    return { kind: 'LINES', path: text('path'), side: record.side, line: start, ...(end !== undefined ? { endLine: end } : {}) };
  }
  if (record.kind === 'STAGE') {
    const section = record.section;
    if (typeof section !== 'number' || !Number.isSafeInteger(section) || section < 0) throw invalid();
    return { kind: 'STAGE', reviewRunId: uuid('reviewRunId'), section };
  }
  if (record.kind === 'FILE') return { kind: 'FILE', path: text('path') };
  if (record.kind === 'THREAD') return { kind: 'THREAD', discussionId: text('discussionId') };
  throw invalid();
}
