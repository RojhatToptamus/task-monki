import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BotHost } from './BotHost';
import { Refusal } from './Refusal';

/** Where a bot reads: a project as its default branch has it, or the worktree of a task. */
export type Place =
  | { kind: 'BRANCH'; repositoryId: string; folder: string }
  | { kind: 'WORKTREE'; folder: string };

const MOST_BYTES = 1024 * 1024;
/** A long line, as of a file that a tool made, says nothing more after so many characters. */
const MOST_OF_LINE = 400;
const NUL = '\0';

const NO_FILE = 'No file has this path. Use find_in_files to see the names.';
const SECRET = 'This file can hold secrets, so nobody reads it here. The agent of a task can say what it needs from it.';

/** Files with secrets, however they are written: `.env`, `.env.local`, and whatever stands in a folder of that name. */
export function holdsSecrets(file: string): boolean {
  return file.normalize('NFKC').split(/[\\/]/u).some((part) => part.toLowerCase().startsWith('.env'));
}

/**
 * Reads the files of a project and never anything else. Git says which files there are: it lists no ignored one, nothing
 * outside and nothing behind a link, so a path counts only where it is in that list, letter by letter.
 */
export class BotReader {
  constructor(private readonly work: Pick<BotHost['work'], 'readGit' | 'defaultTip'>) {}

  /** The lines of one file. */
  async read(place: Place, file: string): Promise<string[]> {
    const text = await this.textOf(place, wholePath(file));
    if (text.includes(NUL)) throw new Refusal('This file is no text.');
    const lines = text.split(/\r\n|\r|\n/u);
    return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
  }

  /** Places that hold these words, or the names of files where none are given. `like`: only files such as `src/**` + `/*.ts`. */
  async find(place: Place, { words, like, most }: { words?: string; like?: string; most: number }): Promise<{ found: string[]; more: boolean }> {
    const pathspecs = ['--', ...(like ? [`:(glob)${like}`] : ['.']), ':(exclude,icase,glob)**/.env*', ':(exclude,icase,glob)**/.env*/**'];
    const files = words === undefined ? await this.names(place, pathspecs) : undefined;
    if (files) return { found: files.slice(0, most), more: files.length > most };
    // The words stand behind their own flag, so Git takes none of them for an option.
    const search = ['grep', '--no-color', '--line-number', '--full-name', '-I', '-i', '-F', '-z', ...(place.kind === 'WORKTREE' ? ['--untracked', '--exclude-standard'] : []), '-e', words!];
    const commit = place.kind === 'BRANCH' ? (await this.work.defaultTip(place.repositoryId)).commit : undefined;
    const out = await this.git(place, [...search, ...(commit ? [commit] : []), ...pathspecs]);
    const hits = out.split('\n').filter(Boolean).flatMap((line) => {
      const [name, at, ...rest] = line.split(NUL);
      const file = commit ? name!.slice(commit.length + 1) : name!;
      return at === undefined || holdsSecrets(file) ? [] : [{ file, at: Number(at), text: rest.join(NUL) }];
    });
    const found: string[] = [];
    const lines = new Map<string, string[] | undefined>();
    for (const hit of hits.slice(0, most)) {
      // Git reads the names of a worktree one by one while an agent can change them, so the words come from the file as it is read safely.
      if (place.kind === 'WORKTREE' && !lines.has(hit.file)) lines.set(hit.file, await this.read(place, hit.file).catch(() => undefined));
      const text = place.kind === 'WORKTREE' ? lines.get(hit.file)?.[hit.at - 1] : hit.text;
      if (text !== undefined) found.push(`${hit.file}:${hit.at}: ${text.trim().slice(0, MOST_OF_LINE)}`);
    }
    return { found, more: hits.length > most };
  }

  /** The folders and files at the top of a project. */
  async top(place: Place & { kind: 'BRANCH' }): Promise<string[]> {
    const { commit } = await this.work.defaultTip(place.repositoryId);
    return (await this.git(place, ['ls-tree', '-z', commit])).split(NUL).filter(Boolean).map((entry) => {
      const [about, name] = entry.split('\t');
      return about!.includes(' tree ') ? `${name}/` : name!;
    });
  }

  /** Whether a preview can start from the default branch: its configuration is a file at the top. */
  async hasPreview(place: Place & { kind: 'BRANCH' }): Promise<boolean> {
    const { commit } = await this.work.defaultTip(place.repositoryId);
    return /^100\d+ blob /mu.test(await this.git(place, ['ls-tree', commit, '--', 'preview.yaml', 'preview.yml']));
  }

  /** The last commits of the default branch: their short id, day and subject. */
  async commits({ repositoryId, folder }: Place & { kind: 'BRANCH' }, most: number): Promise<string[]> {
    const { commit } = await this.work.defaultTip(repositoryId);
    return (await this.work.readGit(folder, ['log', `--max-count=${most}`, '--no-show-signature', '--format=%h %as %s', commit])).split('\n').filter(Boolean);
  }

  /** The names of all files that these patterns allow, without those that can hold secrets. */
  async names(place: Place, pathspecs: string[]): Promise<string[]> {
    const out = place.kind === 'WORKTREE'
      ? await this.git(place, ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '-z', ...pathspecs])
      // `ls-tree` knows no patterns, and an empty search names every file with one.
      : await this.git(place, ['grep', '--name-only', '--full-name', '-z', '-e', '', (await this.work.defaultTip(place.repositoryId)).commit, ...pathspecs]);
    const names = out.split(NUL).filter(Boolean).map((name) => (place.kind === 'WORKTREE' ? name : name.slice(name.indexOf(':') + 1)));
    return names.filter((name) => !holdsSecrets(name));
  }

  private async textOf(place: Place, file: string): Promise<string> {
    if (place.kind === 'WORKTREE') return this.textInWorktree(place.folder, file);
    const { commit } = await this.work.defaultTip(place.repositoryId);
    const [entry] = (await this.git(place, ['ls-tree', '-z', '--long', commit, '--', file], ['--literal-pathspecs'])).split(NUL).filter(Boolean);
    const [, mode, kind, id, size, name] = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]*)$/u.exec(entry ?? '') ?? [];
    if (name !== file || kind !== 'blob' || mode === '120000') throw new Refusal(NO_FILE);
    if (Number(size) > MOST_BYTES) throw new Refusal(tooLarge());
    return this.git(place, ['cat-file', 'blob', id!]);
  }

  /** What Git lists is opened without following a link, and only counts if it is still at that place inside the folder once it is open. */
  private async textInWorktree(folder: string, file: string): Promise<string> {
    const listed = (await this.git({ kind: 'WORKTREE', folder }, ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '-z', '--', file], ['--literal-pathspecs'])).split(NUL);
    if (!listed.includes(file)) throw new Refusal(NO_FILE);
    const root = await fs.realpath(folder);
    const full = path.join(root, ...file.split('/'));
    const handle = await fs.open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => { throw new Refusal(NO_FILE); });
    try {
      const open = await handle.stat({ bigint: true });
      const [real, there] = await Promise.all([fs.realpath(full), fs.lstat(full, { bigint: true })]).catch(() => { throw new Refusal(NO_FILE); });
      // Where capitals do not count, Git can list an ignored file under a name in other ones: only the name on the disk is its own.
      const itself = real.normalize('NFC') === full.normalize('NFC');
      // A second name of a file can be the first name of one outside, and no list tells which.
      if (!open.isFile() || open.nlink > 1n || !itself || there.ino !== open.ino || there.dev !== open.dev) throw new Refusal(NO_FILE);
      if (open.size > BigInt(MOST_BYTES)) throw new Refusal(tooLarge());
      const bytes = Buffer.alloc(MOST_BYTES + 1);
      let length = 0;
      for (let read = 1; read > 0 && length < bytes.length; length += read) ({ bytesRead: read } = await handle.read(bytes, length, bytes.length - length, length));
      if (length > MOST_BYTES) throw new Refusal(tooLarge());
      return bytes.toString('utf8', 0, length);
    } finally {
      await handle.close();
    }
  }

  private async git(place: Place, args: readonly string[], before: readonly string[] = []): Promise<string> {
    try {
      return await this.work.readGit(place.folder, [...before, ...args]);
    } catch (error) {
      const { code, killed } = error as { code?: unknown; killed?: boolean };
      // It found nothing.
      if (args[0] === 'grep' && code === 1) return '';
      if (killed || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Refusal('This finds too much at once. Give more of the words, or a path.');
      throw new Refusal('Git could not read this place. Look at the task or the project first.');
    }
  }
}

const tooLarge = () => 'This file is over 1 MB. Search in it with find_in_files.';

/** A path inside of the project, as Git writes it. Whatever else it is, it names no file there. */
function wholePath(file: string): string {
  const given = file.replace(/^\.\//u, '');
  if (!given || given.length > 500 || /[\u0000-\u001f\\]/u.test(given) || path.isAbsolute(given) || path.win32.isAbsolute(given) ||
    given.split('/').some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')) throw new Refusal(NO_FILE);
  if (holdsSecrets(given)) throw new Refusal(SECRET);
  return given;
}
