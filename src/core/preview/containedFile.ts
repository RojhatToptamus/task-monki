import { constants } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { sameFileIdentity } from '../filesystem/secureFilesystem';
import { within } from './ApplicationPreviewConfiguration';

/** Why a file in a worktree is not read: it is reached through a link out of it, is no regular file, or is too large. */
export class ContainedFileError extends Error {
  constructor(readonly reason: 'OUTSIDE' | 'NOT_REGULAR' | 'TOO_LARGE', message: string) {
    super(message);
    this.name = 'ContainedFileError';
  }
}

/**
 * Opens `relative` inside `root` as the worktree holds it, or undefined when it is not there: its
 * folder must resolve inside `root`, so no link leads out of it; the file itself is opened without
 * following a link (`O_NOFOLLOW`) or waiting on a writer (`O_NONBLOCK`), and must be a regular
 * file on the handle that is read, so one swapped in after a check, a FIFO or a device is never
 * read. Windows has neither flag and opens what a link names, so the path must also still name the
 * opened file itself. The folder is resolved again once the file is open: one swapped for a link
 * meanwhile is refused. The caller closes the handle.
 */
export async function openContainedFile(root: string, relative: string): Promise<FileHandle | undefined> {
  const canonicalRoot = await fs.realpath(root);
  const target = path.resolve(canonicalRoot, relative);
  const folder = await realFolder(path.dirname(target));
  if (folder === undefined) return undefined;
  if (!within(canonicalRoot, folder)) throw new ContainedFileError('OUTSIDE', `${relative} is reached through a link out of the worktree.`);
  const file = path.join(folder, path.basename(target));
  let handle: FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    if (code === 'ELOOP' || code === 'EMLINK') throw new ContainedFileError('NOT_REGULAR', `${relative} must be a regular file, not a link.`);
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw new ContainedFileError('NOT_REGULAR', `${relative} must be a regular file.`);
    const named = await fs.lstat(file).catch(() => undefined);
    if (named?.isSymbolicLink()) throw new ContainedFileError('NOT_REGULAR', `${relative} must be a regular file, not a link.`);
    if (!named || !sameFileIdentity(named, opened) || await realFolder(path.dirname(target)) !== folder) throw new ContainedFileError('OUTSIDE', `${relative} moved while it was read.`);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** The text of `relative` inside `root` (`openContainedFile`), at most `maxBytes` of it; undefined when it is not there. */
export async function readContainedFile(root: string, relative: string, maxBytes: number): Promise<string | undefined> {
  const handle = await openContainedFile(root, relative);
  if (!handle) return undefined;
  try {
    if ((await handle.stat()).size > maxBytes) throw new ContainedFileError('TOO_LARGE', `${relative} is larger than ${maxBytes} bytes.`);
    // One byte more than allowed tells a file that grew after the check from one that did not.
    const bytes = Buffer.alloc(maxBytes + 1);
    let read = 0;
    while (read < bytes.length) {
      const chunk = await handle.read(bytes, read, bytes.length - read, read);
      if (!chunk.bytesRead) break;
      read += chunk.bytesRead;
    }
    if (read > maxBytes) throw new ContainedFileError('TOO_LARGE', `${relative} is larger than ${maxBytes} bytes.`);
    return bytes.subarray(0, read).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function realFolder(folder: string): Promise<string | undefined> {
  try {
    return await fs.realpath(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}
