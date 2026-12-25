import type { PullRequestDiscussion } from '../../shared/contracts';
import type { AskSubject } from '../../shared/chat';
import { formatCommentLocation } from './formatting';
import { discussionAuthor, discussionSummary } from './pullRequestFeedback';

/** What the task's subjects are called: its findings' titles, the walkthrough's intents, its discussions. */
export interface AskSubjectNames {
  findings: ReadonlyMap<string, string>;
  /** The intents of the walkthrough a review wrote, by section. */
  walkthrough?: { reviewRunId: string; titles: readonly string[] };
  discussions: ReadonlyMap<string, string>;
}

/** A discussion as a question names it: who started it, and its first line. */
export function discussionSubjectName(discussion: Pick<PullRequestDiscussion, 'comments'>): string {
  return `${discussionAuthor(discussion) ?? 'Unknown'}: ${discussionSummary(discussion)}`;
}

/**
 * What a question is about, as its line in Ask reads: the finding's title, the
 * lines' or the file's location, the intent's title, or the discussion. One
 * no longer the task's says what it was.
 */
export function askSubjectLabel(subject: AskSubject, names: AskSubjectNames): string {
  switch (subject.kind) {
    case 'FINDING': return names.findings.get(subject.findingId) ?? 'A finding from an earlier review';
    case 'LINES': return formatCommentLocation(subject);
    case 'FILE': return subject.path;
    case 'STAGE': return (names.walkthrough?.reviewRunId === subject.reviewRunId ? names.walkthrough.titles[subject.section] : undefined)
      ?? 'An intent of an earlier walkthrough';
    case 'THREAD': return names.discussions.get(subject.discussionId) ?? 'A discussion on the pull request';
  }
}

/** The field's placeholder, which also names it: what the next question is about. */
export function askPlaceholder(subject: AskSubject | undefined): string {
  switch (subject?.kind) {
    case 'FINDING': return 'Ask about this finding';
    case 'LINES': return subject.endLine && subject.endLine > subject.line ? 'Ask about these lines' : 'Ask about this line';
    case 'FILE': return 'Ask about this file';
    case 'STAGE': return 'Ask about this intent';
    case 'THREAD': return 'Ask about this discussion';
    default: return 'Ask about this chat';
  }
}

const QUOTE_LIMIT = 4_000;

/** An answer as a quotation in the main message, for the person to add their own words to. */
export function quotedAnswer(answer: string): string {
  const text = answer.trim();
  const kept = text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT).trimEnd()}…` : text;
  return `${kept.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`;
}

/** Appends follow-up text to a draft, a blank line apart. */
export function appendToDraft(draft: string, text: string): string {
  const current = draft.trimEnd();
  return current ? `${current}\n\n${text}` : text;
}
