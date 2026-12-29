import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { terminalsOf, type TerminalApp } from './terminals';
import { spawnPortable } from '../process/portableChildProcess';
import type {
  ExecuteOpenTargetActionRequest,
  InspectOpenTargetRequest,
  OpenTargetActionResult,
  OpenTargetAppId,
  OpenTargetDetectedApp,
  OpenTargetEditorId,
  OpenTargetInspection,
  OpenTargetRef,
  ReadWorktreeFileRequest,
  Repository,
  WorktreeFileRead,
  WorktreeRecord
} from '../../shared/contracts';
import { UserFacingError } from '../../shared/userFacingError';

const execFileAsync = promisify(execFile);
const MAX_COPY_FILE_BYTES = 512 * 1024;
const DEFAULT_APP_ID: OpenTargetAppId = 'default';

interface OpenAppDefinition {
  id: OpenTargetEditorId;
  label: string;
  commandNames: string[];
  knownLocations(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): KnownOpenAppLocation[];
  buildArgs(target: ResolvedOpenTarget): string[];
}

interface KnownOpenAppLocation {
  executable: string;
}

interface DetectedOpenApp {
  definition: OpenAppDefinition;
  executable: string;
}

interface DetectedTerminal {
  app: TerminalApp;
  executable: string;
}

interface OpenTargetContext {
  getRepository(repositoryId: string): Promise<Repository | undefined>;
  getWorktree(worktreeId: string): Promise<WorktreeRecord | undefined>;
  getPreviewSource(target: Extract<OpenTargetRef, { type: 'previewSource' }>): Promise<string>;
  /** Whether Git ignores a path of a worktree (in forward slashes); one it cannot judge counts as ignored. */
  gitIgnores(worktreePath: string, relativePath: string): Promise<boolean>;
}

interface ResolvedOpenTarget {
  ref: OpenTargetRef;
  path: string;
  rootPath?: string;
  line?: number;
  column?: number;
  exists: boolean;
  kind: OpenTargetInspection['target']['kind'];
  statSize?: number;
}

interface TextFileReadiness {
  ok: boolean;
  reason?: string;
}

export interface OpenTargetHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  stat(filePath: string): Promise<{ isFile: boolean; isDirectory: boolean; size: number } | null>;
  /** The entry itself, a link not followed; null when there is none. */
  lstat(filePath: string): Promise<{ isSymbolicLink: boolean; isDirectory: boolean } | null>;
  realpath(filePath: string): Promise<string>;
  access(filePath: string, executable?: boolean): Promise<boolean>;
  readFile(filePath: string, rootPath?: string, maxBytes?: number): Promise<Buffer>;
  launchExecutable(executable: string, argv: string[], cwd?: string): Promise<void>;
  openDefault(filePath: string): Promise<void>;
  reveal(filePath: string): Promise<void>;
}

/** How long a detection of installed editors is reused; installing one shows up after this. */
const APP_DETECTION_TTL_MS = 60_000;

export class OpenTargetService {
  private detection?: { at: number; apps: Promise<OpenTargetDetectedApp[]> };
  private terminalDetection?: { at: number; terminals: Promise<DetectedTerminal[]> };
  private readonly pathApi: typeof path.posix | typeof path.win32;

  constructor(private readonly host: OpenTargetHost = createNodeOpenTargetHost()) {
    this.pathApi = platformPath(host.platform);
  }

  async inspect(
    input: InspectOpenTargetRequest,
    context: OpenTargetContext
  ): Promise<OpenTargetInspection> {
    const resolved = await this.resolveTarget(input.target, context);
    const apps = await this.detectApps();
    const preferredAppId =
      apps.find((app) => app.id !== DEFAULT_APP_ID)?.id ?? DEFAULT_APP_ID;
    const copyReadiness = await this.canCopyFileContents(resolved);
    const canReveal = await this.canReveal(resolved);
    const terminals = await this.directoryForTerminal(resolved) ? await this.detectTerminals() : [];

    return {
      target: {
        type: resolved.ref.type,
        kind: resolved.kind
      },
      apps,
      terminals: terminals.map(({ app }) => ({ id: app.id, label: app.label })),
      preferredAppId,
      revealLabel: revealLabel(this.host.platform),
      canOpen: resolved.exists,
      canReveal,
      canCopyFileContents: copyReadiness.ok,
      copyFileContentsDisabledReason: copyReadiness.reason,
      disabledReason: resolved.exists ? undefined : 'Path is missing.'
    };
  }

  async execute(
    input: ExecuteOpenTargetActionRequest,
    context: OpenTargetContext
  ): Promise<OpenTargetActionResult> {
    try {
      const resolved = await this.resolveTarget(input.target, context);
      switch (input.action) {
        case 'copyPath':
          return { ok: true, clipboardText: resolved.path };
        case 'copyFileContents':
          return await this.copyFileContents(resolved);
        case 'reveal':
          await this.reveal(resolved);
          return { ok: true };
        case 'openTerminal':
          await this.openTerminal(resolved, input.appId);
          return { ok: true };
        case 'open':
          await this.openWithApp(resolved, input.appId);
          return { ok: true };
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Reads a regular text file inside a task's recorded worktree, for showing the
   * unchanged lines around a captured change. The path must stay inside the
   * worktree lexically and after symlinks, and a path through any symlink is not
   * a file here: Git records a symlink's target, not the file it points to. Nor
   * is Git's own (`.git`, in any case) or one Git ignores, such as a local
   * environment file: review shows only tracked files and untracked ones Git
   * would add. The file is opened without following a final symlink, checked to
   * be the file the path resolved to, and read up to a size cap; anything else
   * is refused.
   */
  async readWorktreeFile(
    input: ReadWorktreeFileRequest,
    context: OpenTargetContext
  ): Promise<WorktreeFileRead> {
    if (typeof input?.taskId !== 'string' || !input.taskId || typeof input.worktreeId !== 'string' || typeof input.relativePath !== 'string') {
      throw new Error('A task, its worktree and a relative file path are required.');
    }
    const standing = await this.standingWorktreePath(input, context);
    if (standing !== 'FILE') return { status: standing };
    const target = await this.resolveWorktreeFileTarget(
      { type: 'worktreeFile', taskId: input.taskId, worktreeId: input.worktreeId, relativePath: input.relativePath },
      context
    );
    if (!target.exists) return { status: 'MISSING' };
    if (target.kind !== 'file' || !target.rootPath) return { status: 'NOT_FILE' };
    const [realTarget, realRoot] = await Promise.all([
      this.host.realpath(target.path),
      this.host.realpath(target.rootPath)
    ]);
    const lexical = this.pathApi.join(realRoot, this.pathApi.relative(target.rootPath, target.path));
    if (comparablePath(realTarget, this.host.platform) !== comparablePath(lexical, this.host.platform)) {
      return { status: 'NOT_FILE' };
    }
    if ((target.statSize ?? 0) > MAX_COPY_FILE_BYTES) return { status: 'TOO_LARGE' };
    let buffer: Buffer;
    try {
      buffer = await this.host.readFile(target.path, target.rootPath, MAX_COPY_FILE_BYTES);
    } catch (error) {
      // It grew past the cap between the size check and the read.
      if (error instanceof Error && /too large/i.test(error.message)) return { status: 'TOO_LARGE' };
      throw error;
    }
    if (buffer.byteLength > MAX_COPY_FILE_BYTES) return { status: 'TOO_LARGE' };
    if (buffer.includes(0)) return { status: 'BINARY' };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      return { status: 'BINARY' };
    }
    return { status: 'TEXT', text, blobSha1: gitBlobSha1(buffer) };
  }

  /**
   * Each part of a worktree file's path as it stands, no link followed: a link anywhere in it is no
   * file of the worktree, wherever it points, and a missing part is missing. So a read says nothing
   * of what lies outside the worktree, not even whether it is there. Git's own files and the
   * paths Git ignores are no file here either, whether they are there or not. The read that follows
   * checks the opened file again.
   */
  private async standingWorktreePath(
    input: ReadWorktreeFileRequest,
    context: OpenTargetContext
  ): Promise<'FILE' | 'MISSING' | 'NOT_FILE'> {
    const worktree = await requireWorktree(context, input.worktreeId, input.taskId);
    const resolvedPath = this.pathApi.resolve(worktree.worktreePath, this.normalizeRelativePath(input.relativePath));
    this.assertPathWithinRoot(resolvedPath, worktree.worktreePath);
    const segments = this.pathApi.relative(worktree.worktreePath, resolvedPath).split(this.pathApi.sep).filter(Boolean);
    if (segments.some((segment) => segment.toLowerCase() === '.git')) return 'NOT_FILE';
    const standing = await this.standingSegments(worktree.worktreePath, segments);
    // Asked of a path with no link in it, which Git judges by its rules whether it is there or not.
    if (standing === 'NOT_FILE' || await context.gitIgnores(worktree.worktreePath, segments.join('/'))) return 'NOT_FILE';
    return standing;
  }

  private async standingSegments(root: string, segments: readonly string[]): Promise<'FILE' | 'MISSING' | 'NOT_FILE'> {
    let current = root;
    for (const [index, segment] of segments.entries()) {
      current = this.pathApi.join(current, segment);
      const entry = await this.host.lstat(current);
      if (!entry) return 'MISSING';
      if (entry.isSymbolicLink) return 'NOT_FILE';
      if (index < segments.length - 1 && !entry.isDirectory) return 'MISSING';
    }
    return 'FILE';
  }

  private async resolveTarget(
    target: OpenTargetRef,
    context: OpenTargetContext
  ): Promise<ResolvedOpenTarget> {
    switch (target.type) {
      case 'previewSource': {
        const source = this.normalizeLocalPath(await context.getPreviewSource(target));
        const resolved = await this.classifyPath(target, source, source);
        if (resolved.exists && resolved.kind !== 'directory') {
          throw new UserFacingError('The preview source is no longer a folder.');
        }
        return resolved;
      }
      case 'repository':
        return await this.resolveRepositoryTarget(target, context);
      case 'worktree':
        return await this.resolveWorktreeTarget(target, context);
      case 'worktreeFile':
        return await this.resolveWorktreeFileTarget(target, context);
    }
  }

  private async resolveRepositoryTarget(
    ref: Extract<OpenTargetRef, { type: 'repository' }>,
    context: OpenTargetContext
  ): Promise<ResolvedOpenTarget> {
    const repository = await context.getRepository(ref.repositoryId);
    if (!repository) {
      throw new Error('Repository is not recorded by Task Monki.');
    }
    if (repository.status === 'DISCONNECTED') {
      throw new UserFacingError('The project is disconnected.');
    }
    const normalized = this.normalizeLocalPath(repository.path);
    if (ref.relativePath === undefined) return await this.classifyPath(ref, normalized, normalized);
    return await this.resolveFileIn(normalized, ref.relativePath, ref);
  }

  private async resolveWorktreeTarget(
    ref: Extract<OpenTargetRef, { type: 'worktree' }>,
    context: OpenTargetContext
  ): Promise<ResolvedOpenTarget> {
    const worktree = await requireWorktree(context, ref.worktreeId, ref.taskId);
    return await this.classifyPath(ref, worktree.worktreePath, worktree.worktreePath);
  }

  private async resolveWorktreeFileTarget(
    ref: Extract<OpenTargetRef, { type: 'worktreeFile' }>,
    context: OpenTargetContext
  ): Promise<ResolvedOpenTarget> {
    const worktree = await requireWorktree(context, ref.worktreeId, ref.taskId);
    return {
      ...await this.resolveFileIn(worktree.worktreePath, ref.relativePath, ref),
      line: positiveInt(ref.line),
      column: positiveInt(ref.column)
    };
  }

  /** A file by its path in a folder, which it never leaves, neither by its name nor by a link. */
  private async resolveFileIn(root: string, relativePath: string, ref: OpenTargetRef): Promise<ResolvedOpenTarget> {
    const resolvedPath = this.pathApi.resolve(root, this.normalizeRelativePath(relativePath));
    this.assertPathWithinRoot(resolvedPath, root);
    const classified = await this.classifyPath(ref, resolvedPath, root);
    await this.assertExistingPathWithinRoot(classified, root);
    return classified;
  }

  private async classifyPath(
    ref: OpenTargetRef,
    filePath: string,
    rootPath?: string
  ): Promise<ResolvedOpenTarget> {
    const stat = await this.host.stat(filePath);
    const kind: ResolvedOpenTarget['kind'] = stat
      ? stat.isFile
        ? 'file'
        : stat.isDirectory
          ? 'directory'
          : 'other'
      : 'missing';
    return {
      ref,
      path: filePath,
      rootPath,
      exists: Boolean(stat),
      kind,
      statSize: stat?.size
    };
  }

  private async assertExistingPathWithinRoot(
    target: ResolvedOpenTarget,
    rootPath: string
  ): Promise<void> {
    if (!target.exists) {
      return;
    }
    const [realTarget, realRoot] = await Promise.all([
      this.host.realpath(target.path),
      this.host.realpath(rootPath)
    ]);
    this.assertPathWithinRoot(realTarget, realRoot);
  }

  /**
   * The installed editors, reused for a minute: every menu opening inspects the target, and probing
   * each editor's command and install locations takes long enough to feel in the menu.
   */
  private detectApps(): Promise<OpenTargetDetectedApp[]> {
    const now = Date.now();
    if (!this.detection || now - this.detection.at > APP_DETECTION_TTL_MS) {
      const apps = this.probeApps();
      this.detection = { at: now, apps };
      apps.catch(() => { this.detection = undefined; });
    }
    return this.detection.apps;
  }

  private async probeApps(): Promise<OpenTargetDetectedApp[]> {
    const detected = await Promise.all(APP_DEFINITIONS.map((definition) => this.detectApp(definition)));
    return [
      ...detected
        .filter((app): app is DetectedOpenApp => Boolean(app))
        .map((app) => ({ id: app.definition.id, label: app.definition.label })),
      {
        id: DEFAULT_APP_ID,
        label: 'Default app'
      }
    ];
  }

  private async detectApp(definition: OpenAppDefinition): Promise<DetectedOpenApp | undefined> {
    const knownLocations = this.knownLocations(definition);
    const pathCandidate = await resolveExecutableFromPath(
      definition.commandNames,
      this.host
    );
    if (pathCandidate) {
      return { definition, executable: pathCandidate };
    }

    for (const location of knownLocations) {
      if (await this.host.access(location.executable, true)) {
        return { definition, executable: location.executable };
      }
    }
    return undefined;
  }

  private knownLocations(definition: OpenAppDefinition): KnownOpenAppLocation[] {
    return definition
      .knownLocations(this.host.platform, this.host.env)
      .map((location) => ({ executable: expandHome(location.executable, this.pathApi) }));
  }

  private async canCopyFileContents(target: ResolvedOpenTarget): Promise<TextFileReadiness> {
    try {
      return (await this.readTextFileContents(target)).readiness;
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : 'File contents could not be read.'
      };
    }
  }

  private async readTextFileContents(
    target: ResolvedOpenTarget
  ): Promise<{ readiness: TextFileReadiness; text?: string }> {
    if (!target.exists) {
      return { readiness: { ok: false, reason: 'File is missing.' } };
    }
    if (target.kind !== 'file') {
      return { readiness: { ok: false, reason: 'Target is not a file.' } };
    }
    if ((target.statSize ?? 0) > MAX_COPY_FILE_BYTES) {
      return { readiness: { ok: false, reason: 'File is too large to copy safely.' } };
    }
    const buffer = await this.host.readFile(
      target.path,
      target.rootPath,
      MAX_COPY_FILE_BYTES
    );
    if (buffer.byteLength > MAX_COPY_FILE_BYTES) {
      return { readiness: { ok: false, reason: 'File is too large to copy safely.' } };
    }
    if (buffer.includes(0)) {
      return { readiness: { ok: false, reason: 'Binary file contents cannot be copied.' } };
    }
    try {
      return {
        readiness: { ok: true },
        text: new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      };
    } catch {
      return { readiness: { ok: false, reason: 'File is not valid UTF-8 text.' } };
    }
  }

  private async copyFileContents(target: ResolvedOpenTarget): Promise<OpenTargetActionResult> {
    const result = await this.readTextFileContents(target);
    if (!result.readiness.ok || result.text === undefined) {
      return { ok: false, message: result.readiness.reason };
    }
    return {
      ok: true,
      clipboardText: result.text
    };
  }

  private async canReveal(target: ResolvedOpenTarget): Promise<boolean> {
    const revealPath = await this.revealPathFor(target);
    return Boolean(revealPath);
  }

  private async reveal(target: ResolvedOpenTarget): Promise<void> {
    const revealPath = await this.revealPathFor(target);
    if (!revealPath) {
      throw new UserFacingError('No existing parent folder could be revealed.');
    }
    await this.host.reveal(revealPath);
  }

  private async revealPathFor(target: ResolvedOpenTarget): Promise<string | undefined> {
    if (target.exists) {
      return target.path;
    }
    const parent = this.pathApi.dirname(target.path);
    const stat = await this.host.stat(parent);
    return stat?.isDirectory ? parent : undefined;
  }

  private async openDefault(target: ResolvedOpenTarget): Promise<void> {
    if (!target.exists) {
      throw new UserFacingError('Path is missing.');
    }
    await this.host.openDefault(target.path);
  }

  private async openWithApp(
    target: ResolvedOpenTarget,
    appId: OpenTargetAppId | undefined
  ): Promise<void> {
    if (!target.exists) {
      throw new UserFacingError('Path is missing.');
    }
    if (!appId || appId === DEFAULT_APP_ID) {
      await this.openDefault(target);
      return;
    }
    const detected = await this.detectApp(requireAppDefinition(appId));
    if (!detected) {
      throw new UserFacingError(`${appLabel(appId)} is not available.`);
    }
    await this.host.launchExecutable(
      detected.executable,
      detected.definition.buildArgs(target),
      target.kind === 'directory' ? target.path : target.rootPath ?? this.pathApi.dirname(target.path)
    );
  }

  /** Opens the terminal that was chosen, or the first one, in the target's folder. */
  private async openTerminal(target: ResolvedOpenTarget, appId: OpenTargetAppId | undefined): Promise<void> {
    const directory = await this.directoryForTerminal(target);
    if (!directory) throw new UserFacingError('Path is missing.');
    const terminals = await this.detectTerminals();
    const chosen = appId ? terminals.find(({ app }) => app.id === appId) : terminals[0];
    if (!chosen) throw new UserFacingError(appId ? 'This terminal is not installed any more.' : 'No terminal was found.');
    const { executable, argv } = chosen.app.launch(chosen.executable, directory);
    // The folder is an argument or the folder that the program starts in, never a part of a command line.
    await this.host.launchExecutable(executable, argv, directory);
  }

  private detectTerminals(): Promise<DetectedTerminal[]> {
    const now = Date.now();
    if (!this.terminalDetection || now - this.terminalDetection.at >= APP_DETECTION_TTL_MS) {
      const terminals = this.findTerminals();
      this.terminalDetection = { at: now, terminals };
      terminals.catch(() => { this.terminalDetection = undefined; });
    }
    return this.terminalDetection.terminals;
  }

  private async findTerminals(): Promise<DetectedTerminal[]> {
    const found = (await Promise.all(terminalsOf(this.host.platform).map(async (app) => {
      const executable = await this.firstInstalled(app.locations(os.homedir(), this.host.env)) ??
        (app.commandNames.length ? await resolveExecutableFromPath(app.commandNames, this.host) : undefined);
      return executable ? [{ app, executable }] : [];
    }))).flat();
    // The system's own name for its terminal says nothing where the terminal itself was found.
    return found.length > 1 ? found.filter(({ app }) => app.id !== 'default-terminal') : found;
  }

  private async firstInstalled(locations: readonly string[]): Promise<string | undefined> {
    for (const location of locations) if (await this.host.access(location, true)) return location;
    return undefined;
  }

  private async directoryForTerminal(target: ResolvedOpenTarget): Promise<string | undefined> {
    if (target.exists && target.kind === 'directory') {
      return target.path;
    }
    const parent = this.pathApi.dirname(target.path);
    const stat = await this.host.stat(parent);
    return stat?.isDirectory ? parent : undefined;
  }

  private normalizeRelativePath(value: string): string {
    // A lone surrogate (what `isWellFormed` refuses) names no file, and reaches Git as another character.
    if (value.includes('\0') || /\p{Cs}/u.test(value)) {
      throw new Error('Path contains invalid characters.');
    }
    const normalized = value.replace(/[\\/]/g, this.pathApi.sep);
    if (!normalized || this.pathApi.isAbsolute(normalized)) {
      throw new Error('Relative file path is required.');
    }
    const resolved = this.pathApi.normalize(normalized);
    if (resolved === '..' || resolved.startsWith(`..${this.pathApi.sep}`)) {
      throw new Error('File path escapes the worktree.');
    }
    return resolved;
  }

  private normalizeLocalPath(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) {
      return '';
    }
    if (trimmed === this.pathApi.parse(trimmed).root) {
      return trimmed;
    }
    return this.pathApi.resolve(trimmed);
  }

  private assertPathWithinRoot(candidate: string, root: string): void {
    const relative = this.pathApi.relative(
      comparablePath(root, this.host.platform),
      comparablePath(candidate, this.host.platform)
    );
    if (relative === '' || (!relative.startsWith('..') && !this.pathApi.isAbsolute(relative))) {
      return;
    }
    throw new Error('Path escapes the recorded Task Monki root.');
  }
}

export function createNodeOpenTargetHost(): OpenTargetHost {
  return {
    platform: process.platform,
    env: process.env,
    async stat(filePath) {
      try {
        const stat = await fs.stat(filePath);
        return {
          isFile: stat.isFile(),
          isDirectory: stat.isDirectory(),
          size: stat.size
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    async lstat(filePath) {
      try {
        const stat = await fs.lstat(filePath);
        return { isSymbolicLink: stat.isSymbolicLink(), isDirectory: stat.isDirectory() };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
      }
    },
    async realpath(filePath) {
      try {
        return await fs.realpath(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return path.resolve(filePath);
        }
        throw error;
      }
    },
    async access(filePath, executable = false) {
      try {
        await fs.access(
          filePath,
          executable && process.platform !== 'win32' ? fsConstants.X_OK : fsConstants.F_OK
        );
        return true;
      } catch {
        return false;
      }
    },
    readFile(filePath, rootPath, maxBytes) {
      return readFileFromVerifiedDescriptor(filePath, rootPath, maxBytes);
    },
    async launchExecutable(executable, argv, cwd) {
      const child = spawnPortable(executable, argv, {
        cwd,
        detached: true,
        stdio: 'ignore'
      });
      await Promise.race([
        once(child, 'spawn'),
        once(child, 'error').then(([error]) => {
          throw error;
        })
      ]);
      child.unref();
    },
    async openDefault(filePath) {
      await launchPlatformOpen(process.platform, filePath);
    },
    async reveal(filePath) {
      await launchPlatformReveal(process.platform, filePath);
    }
  };
}

async function readFileFromVerifiedDescriptor(
  filePath: string,
  rootPath?: string,
  maxBytes = MAX_COPY_FILE_BYTES
): Promise<Buffer> {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > MAX_COPY_FILE_BYTES
  ) {
    throw new Error('File copy size limit is invalid.');
  }
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(
      filePath,
      fsConstants.O_RDONLY |
        (fsConstants.O_NOFOLLOW ?? 0) |
        (fsConstants.O_NONBLOCK ?? 0)
    );
  } catch (error) {
    throw new UserFacingError('File could not be opened safely.', { cause: error });
  }

  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new UserFacingError('Target is not a file.');
    if (before.size > maxBytes) throw new UserFacingError('File is too large to copy safely.');

    if (rootPath) {
      const [realRoot, realTarget] = await Promise.all([
        fs.realpath(rootPath),
        fs.realpath(filePath)
      ]);
      assertContainedPath(realTarget, realRoot);
      const pathStat = await fs.stat(realTarget);
      if (!sameOpenFileIdentity(before, pathStat)) {
        throw new UserFacingError('File changed while it was being opened.');
      }
    }

    // Sized by the file, not the cap: many reads at once hold what their files hold. One byte more
    // than the file shows that it grew, which the second look at it then refuses.
    const buffer = Buffer.alloc(before.size + 1);
    let byteCount = 0;
    while (byteCount < buffer.byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        byteCount,
        buffer.byteLength - byteCount,
        byteCount
      );
      if (bytesRead === 0) break;
      byteCount += bytesRead;
    }
    if (byteCount > maxBytes) throw new UserFacingError('File is too large to copy safely.');

    const after = await handle.stat();
    if (
      !sameOpenFileIdentity(before, after) ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new UserFacingError('File changed while it was being copied.');
    }
    return buffer.subarray(0, byteCount);
  } finally {
    await handle.close();
  }
}

/** Git's object id for a blob with these bytes: the SHA-1 of "blob <size>\0" followed by the bytes. */
function gitBlobSha1(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

function assertContainedPath(candidate: string, root: string): void {
  const relative = path.relative(root, candidate);
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return;
  throw new Error('Path escapes the recorded Task Monki root.');
}

function sameOpenFileIdentity(
  left: { dev: number | bigint; ino: number | bigint },
  right: { dev: number | bigint; ino: number | bigint }
): boolean {
  if (left.dev !== right.dev) return false;
  return left.ino === 0 || right.ino === 0 || left.ino === right.ino;
}

const APP_DEFINITIONS: OpenAppDefinition[] = [
  {
    id: 'vscode',
    label: 'VS Code',
    commandNames: ['code'],
    knownLocations: (platform, env) => knownEditorLocations('vscode', platform, env),
    buildArgs: (target) => codeLikeArgs(target)
  },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    commandNames: ['code-insiders'],
    knownLocations: (platform, env) => knownEditorLocations('vscode-insiders', platform, env),
    buildArgs: (target) => codeLikeArgs(target)
  },
  {
    id: 'cursor',
    label: 'Cursor',
    commandNames: ['cursor'],
    knownLocations: (platform, env) => knownEditorLocations('cursor', platform, env),
    buildArgs: (target) => codeLikeArgs(target)
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    commandNames: ['windsurf'],
    knownLocations: (platform, env) => knownEditorLocations('windsurf', platform, env),
    buildArgs: (target) => codeLikeArgs(target)
  },
  {
    id: 'sublime',
    label: 'Sublime Text',
    commandNames: ['subl'],
    knownLocations: (platform, env) => knownEditorLocations('sublime', platform, env),
    buildArgs: (target) => [targetWithLineSuffix(target)]
  },
  {
    id: 'intellij-idea',
    label: 'IntelliJ IDEA',
    commandNames: ['idea', 'idea64'],
    knownLocations: (platform, env) => knownEditorLocations('intellij-idea', platform, env),
    buildArgs: (target) => intellijArgs(target)
  },
  {
    id: 'xcode',
    label: 'Xcode',
    commandNames: ['xed'],
    knownLocations: (platform) =>
      platform === 'darwin'
        ? [
            {
              executable: '/usr/bin/xed'
            }
          ]
        : [],
    buildArgs: (target) =>
      target.line && target.kind !== 'directory'
        ? ['-l', String(target.line), target.path]
        : [target.path]
  },
  {
    id: 'zed',
    label: 'Zed',
    // On Linux a `zed` on the PATH can be the event daemon of ZFS, so only its other name counts there.
    commandNames: process.platform === 'linux' ? ['zeditor'] : ['zed'],
    knownLocations: (platform, env) => knownEditorLocations('zed', platform, env),
    buildArgs: (target) => [targetWithLineSuffix(target)]
  }
];

async function resolveExecutableFromPath(
  commandNames: readonly string[],
  host: OpenTargetHost
): Promise<string | undefined> {
  const hostPath = platformPath(host.platform);
  const pathEntries = (host.env.PATH ?? '').split(pathDelimiter(host.platform)).filter(Boolean);
  for (const entry of pathEntries) {
    for (const commandName of commandNames) {
      for (const name of candidateExecutableNames(commandName, host)) {
        const candidate = hostPath.join(entry, name);
        if (await host.access(candidate, true)) {
          return candidate;
        }
      }
    }
  }
  return undefined;
}

function candidateExecutableNames(commandName: string, host: OpenTargetHost): string[] {
  if (host.platform !== 'win32' || path.win32.extname(commandName)) {
    return [commandName];
  }
  const extensions = (host.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean);
  return [commandName, ...extensions.map((extension) => `${commandName}${extension}`)];
}

function knownEditorLocations(
  appId: Exclude<OpenTargetEditorId, 'xcode'>,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): KnownOpenAppLocation[] {
  const hostPath = platformPath(platform);
  if (platform === 'darwin') {
    const home = os.homedir();
    const applications = ['/Applications', hostPath.join(home, 'Applications')];
    const appNames: Record<typeof appId, string> = {
      vscode: 'Visual Studio Code.app',
      'vscode-insiders': 'Visual Studio Code - Insiders.app',
      cursor: 'Cursor.app',
      windsurf: 'Windsurf.app',
      sublime: 'Sublime Text.app',
      'intellij-idea': 'IntelliJ IDEA.app',
      zed: 'Zed.app'
    };
    const appName = appNames[appId];
    return applications.map((base) => {
      const appPath = hostPath.join(base, appName);
      return {
        executable: hostPath.join(appPath, macExecutableFor(appId))
      };
    });
  }

  if (platform === 'win32') {
    return windowsEditorLocations(appId, env);
  }

  return linuxEditorLocations(appId);
}

function macExecutableFor(
  appId: Exclude<OpenTargetEditorId, 'xcode'>
): string {
  switch (appId) {
    case 'vscode':
      return 'Contents/Resources/app/bin/code';
    case 'vscode-insiders':
      return 'Contents/Resources/app/bin/code-insiders';
    case 'cursor':
      return 'Contents/Resources/app/bin/cursor';
    case 'windsurf':
      return 'Contents/Resources/app/bin/windsurf';
    case 'sublime':
      return 'Contents/SharedSupport/bin/subl';
    case 'intellij-idea':
      return 'Contents/MacOS/idea';
    case 'zed':
      return 'Contents/MacOS/cli';
  }
}

function windowsEditorLocations(
  appId: Exclude<OpenTargetEditorId, 'xcode'>,
  env: NodeJS.ProcessEnv
): KnownOpenAppLocation[] {
  const winPath = path.win32;
  const localAppData = env.LOCALAPPDATA ?? '';
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const userProfile = env.USERPROFILE ?? '';
  switch (appId) {
    case 'vscode':
      {
        const appRoot = winPath.join(localAppData, 'Programs', 'Microsoft VS Code');
        return [
          {
            executable: winPath.join(appRoot, 'bin', 'code.cmd')
          }
        ];
      }
    case 'vscode-insiders':
      {
        const appRoot = winPath.join(
          localAppData,
          'Programs',
          'Microsoft VS Code Insiders'
        );
        return [
          {
            executable: winPath.join(appRoot, 'bin', 'code-insiders.cmd')
          }
        ];
      }
    case 'cursor':
      {
        const appRoot = winPath.join(localAppData, 'Programs', 'Cursor');
        return [
          {
            executable: winPath.join(appRoot, 'resources', 'app', 'bin', 'cursor.cmd')
          }
        ];
      }
    case 'windsurf':
      return [
        {
          executable: winPath.join(userProfile, '.codeium', 'windsurf', 'bin', 'windsurf.cmd')
        }
      ];
    case 'sublime':
      {
        const appRoot = winPath.join(programFiles, 'Sublime Text');
        return [
          {
            executable: winPath.join(appRoot, 'subl.exe')
          }
        ];
      }
    case 'intellij-idea':
      return [
        {
          executable: winPath.join(localAppData, 'JetBrains', 'Toolbox', 'scripts', 'idea.cmd')
        },
        {
          executable: winPath.join(
            programFiles,
            'JetBrains',
            'IntelliJ IDEA',
            'bin',
            'idea64.exe'
          )
        }
      ];
    case 'zed':
      return [{ executable: winPath.join(localAppData, 'Programs', 'Zed', 'bin', 'zed.exe') }];
  }
}

function linuxEditorLocations(
  appId: Exclude<OpenTargetEditorId, 'xcode'>
): KnownOpenAppLocation[] {
  switch (appId) {
    case 'windsurf':
      return [{ executable: '~/.codeium/windsurf/bin/windsurf' }];
    case 'zed':
      return [{ executable: '~/.local/bin/zed' }];
    default:
      return [];
  }
}

function codeLikeArgs(target: ResolvedOpenTarget): string[] {
  if (target.line && target.kind !== 'directory') {
    return ['--goto', targetWithLineSuffix(target)];
  }
  return [target.path];
}

function intellijArgs(target: ResolvedOpenTarget): string[] {
  if (target.kind === 'directory') {
    return [target.path];
  }
  const args: string[] = [];
  if (target.rootPath) {
    args.push(target.rootPath);
  }
  if (target.line) {
    args.push('--line', String(target.line));
  }
  if (target.column) {
    args.push('--column', String(target.column));
  }
  args.push(target.path);
  return args;
}

function targetWithLineSuffix(target: ResolvedOpenTarget): string {
  if (!target.line || target.kind === 'directory') {
    return target.path;
  }
  return target.column
    ? `${target.path}:${target.line}:${target.column}`
    : `${target.path}:${target.line}`;
}

function requireAppDefinition(appId: OpenTargetAppId): OpenAppDefinition {
  const definition = APP_DEFINITIONS.find((candidate) => candidate.id === appId);
  if (!definition) {
    throw new Error('Default app should be handled separately.');
  }
  return definition;
}

function appLabel(appId: OpenTargetAppId): string {
  return appId === DEFAULT_APP_ID
    ? 'Default app'
    : requireAppDefinition(appId).label;
}

async function requireWorktree(
  context: OpenTargetContext,
  worktreeId: string,
  taskId?: string
): Promise<WorktreeRecord> {
  const worktree = await context.getWorktree(worktreeId);
  if (!worktree || (taskId && worktree.taskId !== taskId)) {
    throw new Error('Worktree is not recorded by Task Monki.');
  }
  return worktree;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function expandHome(value: string, hostPath: typeof path.posix | typeof path.win32): string {
  return value.startsWith('~/') ? hostPath.join(os.homedir(), value.slice(2)) : value;
}

function platformPath(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

function pathDelimiter(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':';
}

function comparablePath(filePath: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? filePath.toLowerCase() : filePath;
}

function revealLabel(platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return 'Reveal in Finder';
  }
  if (platform === 'win32') {
    return 'Reveal in File Explorer';
  }
  return 'Show in Files';
}

async function launchPlatformOpen(platform: NodeJS.Platform, filePath: string): Promise<void> {
  if (platform === 'darwin') {
    await execFileAsync('open', [filePath]);
    return;
  }
  if (platform === 'win32') {
    await execFileAsync('explorer.exe', [filePath]);
    return;
  }
  await execFileAsync('xdg-open', [filePath]);
}

async function launchPlatformReveal(platform: NodeJS.Platform, filePath: string): Promise<void> {
  if (platform === 'darwin') {
    await execFileAsync('open', ['-R', filePath]);
    return;
  }
  if (platform === 'win32') {
    const stat = await fs.stat(filePath).catch(() => undefined);
    const argv = stat?.isDirectory() ? [filePath] : [`/select,${filePath}`];
    await execFileAsync('explorer.exe', argv);
    return;
  }
  const stat = await fs.stat(filePath).catch(() => undefined);
  await execFileAsync('xdg-open', [stat?.isDirectory() ? filePath : path.dirname(filePath)]);
}
