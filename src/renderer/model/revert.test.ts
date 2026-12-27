import { describe, expect, it } from 'vitest';
import { inspectGitDiffEvidence } from './diffEvidence';
import { filesThatDiffer, hunkAt, revertsChanges } from './revert';

const evidence = (committed: string, unstaged: string, staged = 'No staged diff.') =>
  inspectGitDiffEvidence(`# Git diff evidence\n\n## Committed diff\n\n${committed || 'No committed diff.'}\n\n## Staged diff\n\n${staged}\n\n## Unstaged diff\n\n${unstaged || 'No unstaged diff.'}\n`).files;
const modified = (path: string, from: string, to: string, hunks = '@@ -1 +1 @@\n-a\n+b') => `diff --git a/${path} b/${path}\nindex ${from}..${to} 100644\n--- a/${path}\n+++ b/${path}\n${hunks}`;
const added = (path: string, to: string) => `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..${to}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+a`;
const removed = (path: string, from: string) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex ${from}..0000000\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-a`;
const paths = (committed: string, unstaged: string) => filesThatDiffer(evidence(committed, unstaged)).map((file) => file.path);

describe('what a change is once a commit of it was put back', () => {
  it('leaves out a file that is again as it was, and keeps one that only came near', () => {
    expect(paths(modified('back.ts', 'aaaaaaa', 'bbbbbbb'), modified('back.ts', 'bbbbbbb1', 'aaaaaaa1'))).toEqual([]);
    expect(paths(modified('near.ts', 'aaaaaaa', 'bbbbbbb'), modified('near.ts', 'bbbbbbb', 'ccccccc'))).toEqual(['near.ts']);
    expect(paths(added('new.ts', 'bbbbbbb'), removed('new.ts', 'bbbbbbb'))).toEqual([]);
    expect(paths(removed('gone.ts', 'aaaaaaa'), added('gone.ts', 'aaaaaaa'))).toEqual([]);
    // Not committed, a new file is a change however empty it is.
    expect(paths('', 'diff --git a/empty.ts b/empty.ts\nnew file mode 100644\nindex 0000000..0000000\n--- /dev/null\n+++ b/empty.ts')).toEqual(['empty.ts']);
  });

  it('leaves out both names of a file that was moved and went back', () => {
    const moved = 'diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts';
    expect(paths(moved, `${removed('new.ts', 'aaaaaaa')}\n${added('old.ts', 'aaaaaaa')}`)).toEqual([]);
    expect(paths(moved, `${removed('new.ts', 'aaaaaaa')}\n${added('old.ts', 'ccccccc')}`)).toEqual(['new.ts', 'old.ts']);
  });
});

describe('which changes can be reverted one by one', () => {
  const two = '@@ -1 +1 @@\n-a\n+b\n@@ -9,0 +10,2 @@ total()\n+c\n+d';
  it('offers the changes of a file\'s last layer where each is less than the file', () => {
    const [file] = evidence('', modified('two.ts', 'aaaaaaa', 'bbbbbbb', two));
    expect(revertsChanges(file!, file!.blocks[0]!)).toBe(true);
    const lines = file!.blocks[0]!.lines;
    expect(hunkAt(file!.blocks[0]!, lines.length - 1)).toEqual({ oldStart: 9, oldCount: 0, newStart: 10, newCount: 2 });
    const [one] = evidence('', modified('one.ts', 'aaaaaaa', 'bbbbbbb'));
    expect(revertsChanges(one!, one!.blocks[0]!)).toBe(false);
    const [layered] = evidence(modified('two.ts', 'aaaaaaa', 'bbbbbbb', two), modified('two.ts', 'bbbbbbb', 'ccccccc'));
    // The lines of the first layer are not the file's any more.
    expect(layered!.blocks.map((block) => revertsChanges(layered!, block))).toEqual([false, true]);
  });
});
