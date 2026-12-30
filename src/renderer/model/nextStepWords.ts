import type { PullRequestRecordCheckRow } from './pullRequestRecord';
import { discussionAuthor, discussionSummary, type DiscussionView } from './pullRequestFeedback';
import { findingLevel } from './findings';
import type { ReviewFindingView } from './reviewWorkspace';

/** The title of the next step, and the one fact under it. */
export interface StepWords { title: string; fact?: string }

/** What a review asks for says what it found: the finding itself, or the gravest of several. */
export function reviewStepWords(findings: readonly ReviewFindingView[]): StepWords | undefined {
  const open = findings.filter((finding) => finding.state === 'OPEN').sort((left, right) => findingLevel(left.severity).rank - findingLevel(right.severity).rank);
  const [worst] = open;
  if (!worst) return undefined;
  return { title: worst.title, fact: open.length === 1 ? 'The review found this one thing' : `The gravest of ${open.length} findings, ${findingLevel(worst.severity).label.toLocaleLowerCase()}` };
}

/** A red check says its name, and why it failed where the platform says it. */
export function checksStepWords(failing: readonly PullRequestRecordCheckRow[]): StepWords | undefined {
  if (!failing.length) return undefined;
  const [check] = failing;
  return failing.length > 1 ? { title: `${failing.length} checks failed` } : { title: `${check!.name} failed`, ...(check!.description?.trim() ? { fact: check!.description.trim() } : {}) };
}

/** One comment says who asks what. Several say who waits for how many of them, which the pull request's own line knows. */
export function commentsStepWords(comments: readonly DiscussionView[], line: string | undefined): StepWords | undefined {
  const [comment] = comments;
  if (!comment) return undefined;
  if (comments.length > 1) return line ? { title: line } : { title: `${comments.length} comments wait for an answer` };
  return { title: `${discussionAuthor(comment) ?? 'Somebody'}: ${discussionSummary(comment)}`, ...(line ? { fact: line } : {}) };
}
