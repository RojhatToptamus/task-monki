import { asksForCommit, type CommitChoice, type PendingCommit, type PendingCommitFile } from '../../shared/pendingCommit';

/** From this many files on, a new folder is one line, which opens to its files. */
const FOLDED_FILES = 5;

/** A line of the list: one file, or a new folder with its files. */
export type CommitLine = { file: PendingCommitFile } | { folder: string; files: PendingCommitFile[] };

/**
 * The lines of a commit's list. What Git does not know yet stands first: a folder that a tool wrote, or a file with a
 * secret, gets in this way. What was left out before stands at the end.
 */
export function commitLines(files: readonly PendingCommitFile[]): CommitLine[] {
  const folders = new Map<string, PendingCommitFile[]>();
  for (const file of files) if (file.folder) folders.set(file.folder, [...(folders.get(file.folder) ?? []), file]);
  const lines: { line: CommitLine; place: number }[] = [];
  const place = (file: PendingCommitFile) => (file.leftOut ? 2 : file.status === 'added' ? 0 : 1);
  for (const file of files) {
    const inside = file.folder ? folders.get(file.folder)! : [];
    if (inside.length < FOLDED_FILES) lines.push({ line: { file }, place: place(file) });
    else if (inside[0] === file) lines.push({ line: { folder: file.folder!, files: inside }, place: Math.min(...inside.map(place)) });
  }
  return lines.sort((left, right) => left.place - right.place).map(({ line }) => line);
}

/** The step that a commit goes on to, and what its button says with a commit and without one. */
export type CommitBefore = 'commit' | 'draft' | 'push' | 'pull' | 'base';

const STEPS: Record<CommitBefore, { commit: string; without?: string }> = {
  commit: { commit: 'Commit' },
  // The dialog of the pull request comes back after it.
  draft: { commit: 'Commit', without: 'Leave out' },
  push: { commit: 'Commit and push', without: 'Push' },
  pull: { commit: 'Commit and pull', without: 'Pull' },
  base: { commit: 'Commit and update', without: 'Update' }
};

/** The button of the dialog, and why it waits. With no file chosen nothing is committed, and what comes after it goes on. */
export function commitStep(before: CommitBefore, chosen: number, message: string): { label: string; held?: string } {
  const { commit, without } = STEPS[before];
  if (!chosen) return without ? { label: without } : { label: commit, held: 'Choose a file' };
  return { label: commit, ...(message.trim() ? {} : { held: 'Write a message' }) };
}

/** What a step commits on its way, in one line. Nothing where all is committed or left out. */
export function commitSummary(pending: PendingCommit | null | undefined): string | undefined {
  if (!asksForCommit(pending)) return undefined;
  const files = pending.files.filter((file) => !file.leftOut);
  const added = files.filter((file) => file.status === 'added').length;
  const all = added === files.length;
  return `${files.length} ${all ? 'new ' : ''}${files.length === 1 ? 'file' : 'files'} will be committed${added && !all ? `, ${added} of them new` : ''}`;
}

/** The commit as it is proposed, for a person who changes nothing of it. */
export function proposedCommit(pending: PendingCommit): CommitChoice {
  return { seen: pending.seen, message: pending.message, leaveOut: pending.files.filter((file) => file.leftOut).map((file) => file.path) };
}
