import { describe, expect, it } from 'vitest';
import type { RemoteChangedFile } from '../../shared/remoteWork';
import { readChangedFiles } from './RemoteWorkReader';

const file = (index: number): RemoteChangedFile => ({ path: `file-${index}`, status: 'modified', additions: 1, deletions: 0 });

describe('the changed files of a pull request', () => {
  it('are read page after page to their end, and no further than the limit, which it says', async () => {
    const read = async (all: number) => {
      const asked: number[] = [];
      const change = await readChangedFiles(async (page, size) => {
        asked.push(page);
        return Array.from({ length: Math.max(0, Math.min(size, all - (page - 1) * size)) }, (_, index) => file((page - 1) * size + index));
      });
      return [change.files.length, change.more, asked.length];
    };
    expect([await read(0), await read(250), await read(1_000)]).toEqual([[0, undefined, 1], [250, undefined, 3], [300, true, 3]]);
  });
});
