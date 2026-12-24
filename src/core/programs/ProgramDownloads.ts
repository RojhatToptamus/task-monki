import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import type { ProgramDownload } from '../../shared/programs';
import { execFileOwnedPortable } from '../process/ownedProcess';
import programs from './programs.json';
import { UserFacingError } from '../../shared/userFacingError';

export type ProgramName = keyof typeof programs;

/** One system's file of a program: a `.tgz` or `.zip` with one folder, or the program alone, as `.zst` or as it is (`.exe`); and the file in it that the app starts or loads. */
interface ProgramFile {
  url: string;
  /** Its hash as `<algorithm>-<base64>`. */
  integrity: string;
  size: number;
  unpackedSize: number;
  entry: string;
  /** An archive with no folder around its files. */
  flat?: boolean;
}

export type ProgramList = Readonly<Record<ProgramName, { version: string; files: Readonly<Partial<Record<string, ProgramFile>>> }>>;

export interface ProgramDownloadsOptions {
  /** `programs` in the app's data folder. */
  root: string;
  /** What `id` still downloads changed: it moved on, ended or failed, or `id` needs something else. */
  onChange?: (id: string) => void;
  log?: (message: string) => void;
  list?: ProgramList;
  fetch?: typeof fetch;
}

const PARTIAL = '.partial';
const PROGRESS_INTERVAL_MS = 500;
const UNPACK_TIMEOUT_MS = 10 * 60_000;

/**
 * The programs the app runs and does not ship, each downloaded from its maker's address when a
 * person asks for what needs it: an agent, by its runtime's id, or Design (`needs`). `<root>/<name>/<version>` holds one, unpacked: the folder appears by a rename
 * once its archive had the listed hash and was unpacked whole, so a folder that exists is complete.
 * `<root>/.partial` holds archives under way, which the next download goes on with.
 */
export class ProgramDownloads {
  private readonly list: ProgramList;
  private readonly needed = new Map<string, readonly ProgramName[]>();
  private readonly running = new Map<string, { controller: AbortController; size: Pick<ProgramDownload, 'bytes' | 'diskBytes'>; percent: number; done: Promise<void> }>();
  private readonly errors = new Map<string, NonNullable<ProgramDownload['error']>>();
  private stopped = false;

  constructor(private readonly options: ProgramDownloadsOptions) {
    this.list = options.list ?? programs;
  }

  /** The file of a downloaded program that the app starts or loads; undefined until it is downloaded. */
  entry(name: ProgramName): string | undefined {
    const file = this.file(name);
    return file && existsSync(this.folder(name)) ? path.join(this.folder(name), ...file.entry.split('/')) : undefined;
  }

  /** Says which programs `id` runs on, in the order they are downloaded. */
  needs(id: string, names: readonly ProgramName[]): void {
    const same = this.needed.get(id)?.join() === names.join();
    this.needed.set(id, names);
    if (!same) this.options.onChange?.(id);
  }

  /** What each `id` still downloads. */
  states(): Record<string, ProgramDownload> {
    return Object.fromEntries([...this.needed.keys()].flatMap((id) => {
      const state = this.state(id);
      return state ? [[id, state]] : [];
    }));
  }

  /** Whether `id` has something to download; false where it has everything, or its maker has none for this system. */
  misses(id: string): boolean {
    return this.missing(id).length > 0;
  }

  /** What `id` still downloads, as long as its download is not done; undefined where there is nothing to do. */
  state(id: string): ProgramDownload | undefined {
    const running = this.running.get(id);
    if (running) return { ...running.size, percent: running.percent };
    const files = this.missing(id);
    const error = this.errors.get(id);
    return files.length === 0 ? undefined : { ...sizesOf(files), ...(error ? { error } : {}) };
  }

  /**
   * Downloads what `id` misses, or joins its download under way. The download is done once `use` is:
   * it puts the programs to work. Rejects when the download failed or was cancelled.
   */
  download(id: string, use?: () => Promise<void>): Promise<void> {
    const running = this.running.get(id);
    if (running) return running.done;
    if (this.stopped) return Promise.reject(new UserFacingError('Task Monki is closing.'));
    const controller = new AbortController();
    const files = this.missing(id);
    const size = sizesOf(files);
    const kept = files.reduce((sum, file) => sum + Math.min(file.size, sizeOf(this.archive(file))), 0);
    const job = { controller, size, percent: percentOf(kept, size.bytes), done: Promise.resolve() };
    this.errors.delete(id);
    this.running.set(id, job);
    job.done = this.run(files, size.diskBytes - kept, controller.signal, (received) => {
      job.percent = percentOf(received, size.bytes);
      this.options.onChange?.(id);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        this.errors.set(id, (error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'DISK_FULL' : 'FAILED');
        this.options.log?.(`The download of ${id} failed: ${describe(error)}`);
      }
      throw error;
    }).then(() => use?.()).finally(() => {
      this.running.delete(id);
      this.options.onChange?.(id);
    });
    // Whoever asked may not wait for it; `state` says how it ended.
    job.done.catch(() => undefined);
    this.options.onChange?.(id);
    return job.done;
  }

  /** Stops a download. What it has stays, and the next one goes on from there. */
  async cancel(id: string): Promise<void> {
    const job = this.running.get(id);
    job?.controller.abort();
    await job?.done.catch(() => undefined);
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.running.keys()].map((id) => this.cancel(id)));
  }

  /** As the app starts: removes what a stop cut short while unpacking, and every version the list no longer names. */
  async clean(): Promise<void> {
    const kept = new Set(this.names().map((name) => partialName(this.file(name)!)));
    const partials = (await list(path.join(this.options.root, PARTIAL))).filter((entry) => !kept.has(entry)).map((entry) => path.join(PARTIAL, entry));
    const versions = await Promise.all((await list(this.options.root)).filter((name) => name !== PARTIAL).map(async (name) =>
      (await list(path.join(this.options.root, name))).filter((version) => this.list[name as ProgramName]?.version !== version).map((version) => path.join(name, version))));
    for (const entry of [...partials, ...versions.flat()]) {
      await remove(path.join(this.options.root, entry)).catch((error: unknown) => this.options.log?.(`${entry} was not removed: ${describe(error)}`));
    }
  }

  private names(): ProgramName[] {
    return (Object.keys(this.list) as ProgramName[]).filter((name) => this.file(name));
  }

  private file(name: ProgramName): ProgramFile | undefined {
    return this.list[name].files[`${process.platform}-${process.arch}`] ?? this.list[name].files.any;
  }

  private folder(name: ProgramName): string {
    return path.join(this.options.root, name, this.list[name].version);
  }

  private missing(id: string): Array<ProgramFile & { name: ProgramName }> {
    return (this.needed.get(id) ?? []).flatMap((name) => {
      const file = this.file(name);
      return file && !existsSync(this.folder(name)) ? [{ ...file, name }] : [];
    });
  }

  private archive(file: ProgramFile): string {
    return path.join(this.options.root, PARTIAL, partialName(file));
  }

  private async run(files: ReturnType<ProgramDownloads['missing']>, diskBytes: number, signal: AbortSignal, onReceived: (bytes: number) => void): Promise<void> {
    const partials = path.join(this.options.root, PARTIAL);
    await fs.mkdir(partials, { recursive: true, mode: 0o700 });
    const { bavail, bsize } = await fs.statfs(partials);
    if (bavail * bsize < diskBytes) {
      throw Object.assign(new UserFacingError('The disk has too little free space.'), { code: 'ENOSPC' });
    }
    let done = 0;
    let reported = 0;
    for (const file of files) {
      const archive = this.archive(file);
      await this.fetch(file, archive, signal, (received) => {
        const now = Date.now();
        if (now - reported < PROGRESS_INTERVAL_MS) return;
        reported = now;
        onReceived(done + received);
      });
      if (!(await matches(archive, file.integrity, signal))) {
        await remove(archive);
        throw new Error(`${file.url} does not have the listed hash.`);
      }
      await this.unpack(file, archive, this.folder(file.name), signal);
      done += file.size;
    }
  }

  /** The rest of an archive, after what an earlier download left of it. */
  private async fetch(file: ProgramFile, archive: string, signal: AbortSignal, onReceived: (bytes: number) => void): Promise<void> {
    if (new URL(file.url).protocol !== 'https:') throw new Error(`${file.url} is not an HTTPS address.`);
    let received = sizeOf(archive);
    if (received >= file.size) return;
    const response = await (this.options.fetch ?? fetch)(file.url, {
      signal, redirect: 'error', ...(received > 0 ? { headers: { range: `bytes=${received}-` } } : {})
    });
    const continues = response.status === 206 && response.headers.get('content-range')?.startsWith(`bytes ${received}-`);
    if (!response.body || !(continues || response.status === 200)) {
      await response.body?.cancel();
      throw new Error(`${file.url} answered ${response.status}.`);
    }
    if (!continues) received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        received += chunk.byteLength;
        if (received > file.size) return next(new Error(`${file.url} is larger than listed.`));
        onReceived(received);
        next(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), limit,
      createWriteStream(archive, { flags: continues ? 'a' : 'w', mode: 0o600 }), { signal }).catch(async (error: unknown) => {
      if (received > file.size) await remove(archive);
      throw error;
    });
    if (received < file.size) throw new Error(`${file.url} ended early.`);
  }

  private async unpack(file: ProgramFile, archive: string, folder: string, signal: AbortSignal): Promise<void> {
    const staging = `${archive}.unpacking`;
    await remove(staging);
    await fs.mkdir(staging, { mode: 0o700 });
    try {
      const entry = path.join(staging, ...file.entry.split('/'));
      if (file.url.endsWith('.zst')) await pipeline(createReadStream(archive), createZstdDecompress(), createWriteStream(entry), { signal });
      else if (file.url.endsWith('.exe')) await fs.rename(archive, entry);
      // Every supported system has it, and it keeps each file inside the folder it unpacks to.
      else await execFileOwnedPortable(TAR, ['-xf', archive, '-C', staging, ...(file.flat ? [] : ['--strip-components', '1'])], { signal, timeout: UNPACK_TIMEOUT_MS });
      await fs.chmod(entry, 0o755);
      signal.throwIfAborted();
      await fs.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
      await renameFolder(staging, folder);
    } finally {
      await remove(staging);
    }
    await remove(archive);
  }
}

const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  : process.platform === 'darwin' ? '/usr/bin/tar' : 'tar';

/** Windows refuses to rename a folder while a virus scanner reads the files just written to it. */
async function renameFolder(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      if (process.platform !== 'win32' || attempt === 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

function remove(target: string): Promise<void> {
  return fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function sizesOf(files: readonly ProgramFile[]): Pick<ProgramDownload, 'bytes' | 'diskBytes'> {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  return { bytes, diskBytes: bytes + files.reduce((sum, file) => sum + file.unpackedSize, 0) };
}

/** Checking and unpacking follow the last byte. */
function percentOf(received: number, total: number): number {
  return total === 0 ? 0 :  Math.min(99, Math.floor(received / total * 100));
}

async function list(folder: string): Promise<string[]> {
  return fs.readdir(folder).catch(() => []);
}

function sizeOf(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

function partialName(file: ProgramFile): string {
  return Buffer.from(file.integrity.slice(file.integrity.indexOf('-') + 1), 'base64').toString('hex').slice(0, 32);
}

async function matches(file: string, integrity: string, signal: AbortSignal): Promise<boolean> {
  const algorithm = integrity.slice(0, integrity.indexOf('-'));
  const hash = createHash(algorithm);
  await pipeline(createReadStream(file), hash, { signal });
  return hash.digest('base64') === integrity.slice(algorithm.length + 1);
}

function describe(error: unknown): string {
  return error instanceof Error ? [error.message, error.cause instanceof Error ? error.cause.message : ''].filter(Boolean).join(' ') : String(error);
}
