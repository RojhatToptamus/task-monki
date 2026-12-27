import { describe, expect, it } from 'vitest';
import type { PendingCommitFile } from '../../shared/pendingCommit';
import { commitLines, commitStep, commitSummary } from './pendingCommit';

const file = (path: string, change: Partial<PendingCommitFile> = {}): PendingCommitFile => ({ path, status: 'modified', additions: 1, deletions: 0, ...change });
const names = (files: PendingCommitFile[]) => commitLines(files).map((line) => ('file' in line ? line.file.path : `${line.folder} ${line.files.length}`));

describe('A commit that a person sees first', () => {
  it('puts what is new first and what was left out last, and folds a new folder with many files', () => {
    const tool = Array.from({ length: 6 }, (_, index) => file(`out/${index}.js`, { status: 'added', folder: 'out/' }));
    expect(names([file('.env', { status: 'added', leftOut: true }), file('README.md'), ...tool, file('src/a.ts', { status: 'added' }), file('docs/x.md', { status: 'added', folder: 'docs/' })]))
      .toEqual(['out/ 6', 'src/a.ts', 'docs/x.md', 'README.md', '.env']);
  });

  it('says in one line what goes in on the way to a pull request, and nothing where nothing waits', () => {
    const say = (...files: PendingCommitFile[]) => commitSummary({ seen: '', message: '', reviewed: false, files });
    const fresh = file('a', { status: 'added' });
    expect(say(file('b'), fresh, file('c'), file('.env', { status: 'added', leftOut: true }))).toBe('3 files will be committed, 1 of them new');
    expect(say(fresh)).toBe('1 new file will be committed');
    expect(say(file('.env', { leftOut: true }))).toBeUndefined();
  });

  it('goes on without a commit where nothing is chosen, but for Commit itself', () => {
    expect(commitStep('push', 0, '')).toEqual({ label: 'Push' });
    expect(commitStep('commit', 0, 'x').held).toBeTruthy();
    expect(commitStep('push', 1, ' ').held).toBeTruthy();
  });
});
