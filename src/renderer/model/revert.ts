import type { RevertHunk } from '../../shared/revert';
import { parseHunkHeader, type DiffBlock, type DiffFile } from './diffEvidence';

/** The files of a change without those that are again as they were before it: what one of Git's layers changed, a later one put back. */
export function filesThatDiffer(files: DiffFile[]): DiffFile[] {
  if (files.every((file) => file.blocks.length < 2)) return files;
  const settled = new Set<string>();
  for (const file of files) {
    const [first, last] = [file.blocks[0], file.blocks.at(-1)];
    if (!first || !last || first === last || file.blocks.some((block) => block.lines.some((line) => line.kind === 'meta' && line.content.startsWith('old mode ')))) continue;
    const [before, now] = [blobs(first), blobs(last)];
    if (file.oldPath && now && isNone(now.new)) {
      // It was moved here and went back: the file stands at its old place, as it was there.
      const back = files.find((other) => other.path === file.oldPath);
      const there = back && blobs(back.blocks.at(-1)!);
      if (back && there && sameBlob(there.new, before?.old ?? now.old)) settled.add(file.id).add(back.id);
    } else if (before && now && sameBlob(before.old, now.new)) settled.add(file.id);
  }
  return settled.size ? files.filter((file) => !settled.has(file.id)) : files;
}

/** What a block's file was and is, by Git's ids, which it shortens. */
function blobs(block: DiffBlock): { old: string; new: string } | undefined {
  for (const line of block.lines) {
    const match = line.kind === 'meta' ? /^index ([0-9a-f]+)\.\.([0-9a-f]+)/u.exec(line.content) : null;
    if (match) return { old: match[1]!, new: match[2]! };
  }
  return undefined;
}

const isNone = (blob: string) => /^0+$/u.test(blob);
const sameBlob = (left: string, right: string) => (isNone(left) || isNone(right) ? isNone(left) && isNone(right) : left.startsWith(right) || right.startsWith(left));

/**
 * Whether the changes of a block can be reverted one by one: they are the file's last layer, so its lines are the file's now,
 * and each is less than the whole file.
 */
export function revertsChanges(file: DiffFile, block: DiffBlock): boolean {
  if (block !== file.blocks.at(-1) || (file.status !== 'modified' && file.status !== 'renamed')) return false;
  // Without what is staged, its old lines stand in no kept version.
  if (block.source === 'unstaged' && file.blocks.some((other) => other.source === 'staged')) return false;
  const changes = block.lines.filter((line) => line.kind === 'hunk').length;
  return changes > 1 || (changes === 1 && (file.blocks.length > 1 || file.status === 'renamed'));
}

/** The ranges of the change that a line of a block belongs to. */
export function hunkAt(block: DiffBlock, index: number): RevertHunk | undefined {
  for (let at = index; at >= 0; at -= 1) {
    const line = block.lines[at];
    if (line?.kind === 'hunk') return hunkRanges(line.content);
  }
  return undefined;
}

export function hunkRanges(header: string): RevertHunk | undefined {
  const parsed = parseHunkHeader(header);
  return parsed && { oldStart: parsed.oldStart, oldCount: parsed.oldCount, newStart: parsed.newStart, newCount: parsed.newCount };
}
