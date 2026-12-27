import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  parsePreviewSpec,
  type AuthorizationRequest,
  type PreviewSpec,
  type PreviewStatus,
  type PreviewDescription,
  type ConfigurationBindingChange,
  type SecretRequirement
} from 'previewhost';
import type {
  ApplicationPreviewSnapshot,
  PreviewConfigurationFile,
  PreviewRequirements,
  ApplicationPreviewRecommendation
} from '../../shared/applicationPreview';
import type { WorktreeRecord } from '../../shared/contracts';
import { canonicalProspectivePath } from './PreviewPaths';
import {
  readPreviewRecipeFile,
  readPreviewRecipeFiles,
  writeReviewedPreviewRecipe
} from './generation/PreviewRecipeFile';
import {
  resolveConfigurationSources,
  missingConnections,
  within,
  reconcileRetainedConfiguration
} from './ApplicationPreviewConfiguration';
import { diagnosePreviewFailure } from './ApplicationPreviewDiagnosis';
import { validatePreviewRecipeDraft } from './generation/PreviewRecipeGenerationService';
import { readPreviewProjectFacts } from './PreviewProjectFacts';
import { startPreviewHost, type PreviewHost, type PreviewHostLaunch } from './PreviewHost';
import type { PreviewUrlHost } from '../design/DesignPreviewRoute';
import type { HostOperations, PreviewSecretsMethods } from '../../shared/host/operations';
import { PreviewFailure } from './PreviewFailure';
import { UserFacingError } from '../../shared/userFacingError';

interface Approval {
  attemptId: string;
  spec: PreviewSpec;
  approve(): void;
}

interface SubmittedConfiguration {
  file: PreviewConfigurationFile;
  spec: PreviewSpec;
}
/** A preview's turn on its worktree's source root, as `withRoot` gives it to the work it runs. */
interface RootTurn {
  readonly name: string;
}
interface RestartReview extends SubmittedConfiguration {
  id: string;
  description: PreviewDescription;
  expected: ReturnType<typeof expected>;
  affected: NonNullable<
    ApplicationPreviewSnapshot['restartReview']
  >['affected'];
  approved: boolean;
}

/** Task Monki owns consent and worktree selection; Previewhost owns every application resource, in the preview host. */
export class ApplicationPreviewService {
  private started = false;
  /** The preview host, opened at the start and again at the next call once it ended. */
  private opening?: Promise<PreviewHost>;
  private readonly submitted = new Map<string, SubmittedConfiguration>();
  private readonly restartReviews = new Map<string, RestartReview>();
  private readonly sourceLocations = new Map<
    string,
    Map<string, { path: string; canonical: string }>
  >();
  private readonly approvals = new Map<string, Approval>();
  /**
   * The last failure diagnosis per preview. A failed attempt's logs and configuration are
   * fixed, so it is computed again only when the attempt or what is serving changes, not on
   * every read.
   */
  private readonly diagnoses = new Map<string, { key: string; diagnosis: Awaited<ReturnType<typeof diagnosePreviewFailure>> }>();
  /**
   * Per preview, the last work that relies on its worktree being one of Previewhost's source roots:
   * a start, a retained start, a step run again, a restart's approval, or a read's passing grant
   * (`inspecting`). Each waits for the one before, so a read never releases a root a start just
   * took. A read waits here only when the root is not held, or a grant is in flight (`granting`).
   */
  private readonly rootWork = new Map<string, Promise<unknown>>();
  /** Per preview, the turn whose work runs now (`withRoot`): a read given that very turn runs in it. */
  private readonly turns = new Map<string, RootTurn>();
  /**
   * Previews whose worktree a read allowed for its inspection alone, from before it asks
   * Previewhost until it has released it: the only roots a read takes back.
   */
  private readonly granting = new Set<string>();
  constructor(
    private readonly options: {
      root: string;
      /** How the preview host's process starts. */
      launch: PreviewHostLaunch;
      openHost?: PreviewUrlHost;
      repositoryPath?(worktree: WorktreeRecord): Promise<string>;
      previewTitle?(name: string): Promise<string>;
      authorizeDesign?: (spec: PreviewSpec) => Promise<boolean>;
      onApproval?(name: string): Promise<void>;
      /** An approved attempt is serving or has ended; Previewhost itself announces neither. */
      onSettled?(name: string): Promise<void>;
    }
  ) {}

  async init(): Promise<void> {
    this.started = true;
    await this.host();
  }

  /** The preview host, opened if it is not. */
  host(): Promise<PreviewHost> {
    if (!this.started) throw new Error('Application previews are not initialized.');
    if (!this.opening) {
      const opening = startPreviewHost({
        root: this.options.root,
        launch: this.options.launch,
        authorize: (host, request) => this.authorize(host, request)
      });
      this.opening = opening;
      // A host that failed to open, or ended, leaves its place to the next call.
      const forget = () => { if (this.opening === opening) this.opening = undefined; };
      opening.then((host) => host.ended.then(forget), forget);
    }
    return this.opening;
  }

  /** Every preview of the host, or none where it is not open. */
  async list(): Promise<PreviewStatus[]> {
    return (await this.opening?.catch(() => undefined))?.list() ?? [];
  }

  private async authorize(host: PreviewHost, request: AuthorizationRequest): Promise<boolean> {
    // These calls are reachable only through verified worktree selection or explicit trusted controls below.
    if (request.operation !== 'start' && request.operation !== 'replace')
      return true;
    if (await this.options.authorizeDesign?.(request.spec))
      return !request.signal.aborted;
    const status = await host.get(request.spec.name);
    const attemptId = status.candidate?.id;
    if (!attemptId || request.signal.aborted) return false;
    const restart = this.restartReviews.get(request.spec.name);
    if (restart?.approved) {
      // Consume even on mismatch. A changed candidate always gets ordinary approval.
      this.restartReviews.delete(request.spec.name);
      if (isDeepStrictEqual(request.spec, parsePreviewSpec(restart.spec))) {
        await host.approveSecretSetup(request.spec, request.signal);
        return this.approved(host, request.spec.name, attemptId, request.signal);
      }
    }
    let cancel!: () => void;
    const decision = new Promise<boolean>((resolve) => {
      const finish = (allowed: boolean) => {
        request.signal.removeEventListener('abort', canceled);
        if (this.approvals.get(request.spec.name)?.attemptId === attemptId)
          this.approvals.delete(request.spec.name);
        resolve(allowed);
      };
      const canceled = () => finish(false);
      cancel = canceled;
      this.approvals.set(request.spec.name, {
        attemptId,
        spec: structuredClone(request.spec),
        approve: () => finish(true)
      });
      request.signal.addEventListener('abort', canceled, { once: true });
      if (request.signal.aborted) canceled();
    });
    let approved: boolean;
    try {
      await this.options.onApproval?.(request.spec.name);
      approved = await decision;
    } catch (error) {
      cancel();
      throw error;
    }
    if (!approved || request.signal.aborted) return false;
    await host.approveSecretSetup(request.spec, request.signal);
    return this.approved(host, request.spec.name, attemptId, request.signal);
  }

  private approved(host: PreviewHost, name: string, attemptId: string, signal: AbortSignal): boolean {
    if (signal.aborted) return false;
    // Settles when the attempt is ready or ends; a closing owner rejects it, which is no news.
    void host.wait(name, attemptId).then(() => this.options.onSettled?.(name)).catch(() => undefined);
    return true;
  }

  name(worktree: Pick<WorktreeRecord, 'id'>): string {
    return `tm-${worktree.id}`;
  }

  /**
   * Lets Previewhost run the worktree's sources: a start, a step run again and a retained start do,
   * in their turn (`withRoot`), never a read. Previewhost keeps at most 32 such roots until a
   * worktree retires.
   */
  private async allowWorktree(worktree: WorktreeRecord): Promise<void> {
    await (await this.host()).allowSources(
      [worktree.worktreePath],
      new AbortController().signal
    );
  }

  /** Whether the preview host runs sources from the worktree's canonical `root` now. */
  private async holdsRoot(worktree: WorktreeRecord, root: string): Promise<boolean> {
    return (await (await this.host()).sourceRoots()).some((allowed) => within(allowed, root));
  }

  /** Whether the worktree is one of Previewhost's source roots now. */
  private async allowed(worktree: WorktreeRecord): Promise<boolean> {
    return this.holdsRoot(worktree, await canonicalProspectivePath(worktree.worktreePath));
  }

  /**
   * Runs `work` after the preview's earlier work on its worktree's source root has settled
   * (`rootWork`). `work` is given its turn: a read it makes says so, and does not wait for the
   * turn it is in.
   */
  private async withRoot<T>(worktree: WorktreeRecord, work: (turn: RootTurn) => Promise<T>): Promise<T> {
    const name = this.name(worktree);
    const held: RootTurn = { name };
    const run = async () => {
      this.turns.set(name, held);
      try {
        return await work(held);
      } finally {
        if (this.turns.get(name) === held) this.turns.delete(name);
      }
    };
    const turn = (this.rootWork.get(name) ?? Promise.resolve()).then(run, run);
    const settled = turn.then(() => undefined, () => undefined);
    this.rootWork.set(name, settled);
    try {
      return await turn;
    } finally {
      if (this.rootWork.get(name) === settled) this.rootWork.delete(name);
    }
  }

  /**
   * Runs an inspection, which Previewhost checks against the host only for a worktree among its
   * source roots. Before a start allowed the worktree, a read allows it for the inspection alone
   * and releases it, in its turn (or in the `turn` its caller holds), so Previewhost is left as it
   * was. Undefined when Previewhost has no room for the root now (32 at most), or could not
   * release it: nothing is inspected this time.
   */
  private async inspecting<T>(worktree: WorktreeRecord, inspect: () => Promise<T>, turn?: RootTurn): Promise<T | undefined> {
    const name = this.name(worktree);
    const root = await canonicalProspectivePath(worktree.worktreePath);
    // Read together, at once: a root Previewhost holds while no read's grant is in flight is a
    // start's, or a connection's, which no read takes back; a read uses it without waiting, even
    // while a start or a restart holds the turn. One held during a grant is that read's to release.
    if (!this.granting.has(name) && await this.holdsRoot(worktree, root)) return inspect();
    const grant = async () => {
      if (await this.allowed(worktree)) return inspect();
      const busy = (error: unknown) => error instanceof PreviewFailure && error.code === 'BUSY';
      this.granting.add(name);
      try {
        try {
          await this.allowWorktree(worktree);
        } catch (error) {
          if (busy(error)) return undefined;
          throw error;
        }
        let inspected: T | undefined;
        try {
          inspected = await inspect();
        } finally {
          try {
            await (await this.host()).releaseSources([await canonicalProspectivePath(worktree.worktreePath)]);
          } catch (error) {
            if (!busy(error)) throw error;
            inspected = undefined;
          }
        }
        return inspected;
      } finally {
        this.granting.delete(name);
      }
    };
    return turn !== undefined && this.turns.get(name) === turn ? grant() : this.withRoot(worktree, grant);
  }

  /**
   * A run's configuration and what Previewhost finds when it checks it against this host. Without
   * room for the worktree as a root, the configuration still reads, with the check's refusal.
   */
  async inspectConfiguration(worktree: WorktreeRecord, attemptId: string, changes: ConfigurationBindingChange[]) {
    const host = await this.host();
    const inspect = () => host.configureBindings(this.name(worktree), attemptId, changes, { operation: 'inspect' });
    return (await this.inspecting(worktree, inspect)) ?? inspect();
  }

  hasPendingApproval(name: string): boolean {
    return this.approvals.has(name) || this.restartReviews.has(name);
  }

  private async status(host: PreviewHost, name: string): Promise<PreviewStatus | undefined> {
    try {
      return await host.get(name);
    } catch (error) {
      if (!(error instanceof PreviewFailure && error.code === 'NOT_FOUND'))
        throw error;
      return undefined;
    }
  }

  read(worktree: WorktreeRecord): Promise<ApplicationPreviewSnapshot> {
    return this.snapshot(worktree);
  }

  /** The worktree's preview, read by work in the worktree's `turn` where it holds one (`withRoot`). */
  private async snapshot(worktree: WorktreeRecord, turn?: RootTurn): Promise<ApplicationPreviewSnapshot> {
    const name = this.name(worktree);
    const host = await this.host();
    const status = await this.status(host, name);
    const alive = new Set(
      (await host.list())
        .flatMap((item) => [
          item.active?.id,
          item.latest?.id,
          item.candidate?.id
        ])
        .filter(Boolean)
    );
    for (const id of this.submitted.keys())
      if (!alive.has(id)) this.submitted.delete(id);
    const record = this.submitted.get(
      (status?.active ?? status?.latest)?.id ?? ''
    );
    let file: PreviewConfigurationFile | undefined;
    let hasConfigurationFile = false;
    let requirements: PreviewRequirements | undefined;
    let configurationError: string | undefined;
    try {
      hasConfigurationFile = await configurationFilePresent(worktree.worktreePath);
      file = await readPreviewRecipeFile(worktree.worktreePath);
      if (file) {
        const resolved = await this.resolve(worktree, file);
        requirements = {
          sources: resolved.sources,
          connections: missingConnections(resolved.spec),
          secrets: await this.availability(host, secretReferences(resolved.spec))
        };
        const databases = managedDatabases(resolved.spec);
        if (databases.length)
          requirements.storage = {
            services: databases,
            state: (await host.keystore.status()).state
          };
        if (resolved.sources.every((source) => source.connected)) {
          const description = await this.inspecting(worktree, () => host.inspect(resolved.spec), turn);
          if (description) requirements.description = description;
        }
      }
    } catch (error) {
      configurationError =
        error instanceof Error ? error.message : 'Cannot read preview.yaml.';
    }
    const approval = this.approvals.get(name);
    const restart = this.restartReviews.get(name);
    const reviewedSpec = restart?.spec ?? approval?.spec;
    if (reviewedSpec) {
      // An open approval belongs to its captured candidate, even if the file changes.
      const databases = managedDatabases(reviewedSpec);
      requirements = {
        sources: [],
        connections: [],
        secrets: await this.availability(host, secretReferences(reviewedSpec)),
        description:
          restart?.description ??
          (await host.describe(name, approval!.attemptId)),
        ...(databases.length
          ? {
              storage: {
                services: databases,
                state: (await host.keystore.status()).state
              }
            }
          : {})
      };
    }
    const latest = status?.candidate ?? status?.latest;
    const diagnosis =
      latest?.state === 'failed'
        ? await this.diagnose(host, name, status!, requirements?.description)
        : undefined;
    if (!diagnosis) this.diagnoses.delete(name);
    return {
      name,
      status,
      projectDirectory: await canonicalProspectivePath(worktree.worktreePath),
      hasConfigurationFile,
      configurationError,
      requirements,
      diagnosis,
      fileSources: requirements?.sources,
      configurationChanged:
        !!file &&
        !!record &&
        (file.name !== record.file.name || file.text !== record.file.text),
      canRestore: !file && !!record,
      restoredRun: !!status?.latest && !this.submitted.has(status.latest.id),
      ...(restart && !restart.approved
        ? {
            restartReview: {
              id: restart.id,
              description: restart.description,
              affected: restart.affected
            }
          }
        : {}),
      ...(approval
        ? {
            approval: {
              attemptId: approval.attemptId,
              description: await host.describe(
                name,
                approval.attemptId
              ),
              secrets: await this.secretAvailability(host, worktree, approval.attemptId),
              affected: await this.liveFolderJobs(host, approval.spec, name)
            }
          }
        : {})
    };
  }

  private async resolve(
    worktree: WorktreeRecord,
    file: PreviewConfigurationFile
  ) {
    const resolved = await resolveConfigurationSources(
      file,
      worktree.worktreePath,
      (await this.options.repositoryPath?.(worktree)) ?? worktree.worktreePath,
      await (await this.host()).sourceRoots(),
      this.sourceLocations.get(worktree.repositoryId) ?? new Map()
    );
    resolved.spec.name = this.name(worktree);
    return resolved;
  }

  async readFile(worktree: WorktreeRecord) {
    const name = this.name(worktree);
    const host = await this.host();
    const status = await host
      .get(name)
      .catch((error) => {
        if (error instanceof PreviewFailure && error.code === 'NOT_FOUND')
          return undefined;
        throw error;
      });
    const previous = this.submitted.get(
      (status?.active ?? status?.latest)?.id ?? ''
    )?.file;
    const files = await readPreviewRecipeFiles(worktree.worktreePath);
    const retained = status?.active ?? status?.latest;
    const reconciliation =
      files.length === 1 && retained && !this.submitted.has(retained.id)
        ? reconcileRetainedConfiguration(
            files[0]!,
            await host.describe(name, retained.id)
          )
        : undefined;
    return files.length > 1
      ? { files, previous }
      : { file: files[0], previous, reconciliation };
  }

  async saveFile(
    worktree: WorktreeRecord,
    original: PreviewConfigurationFile | undefined,
    text: string
  ) {
    // Every route that writes the file meets the same contract as an agent proposal: Previewhost's
    // strict loader, no secret-like literals or concealment placeholders, no fromEnv inputs.
    const validation = validatePreviewRecipeDraft(text);
    if (validation.status !== 'VALID')
      throw new UserFacingError(validation.issues.map((issue) => issue.message).join(' '));
    await writeReviewedPreviewRecipe(worktree.worktreePath, text, original);
    return this.read(worktree);
  }

  async chooseFile(
    worktree: WorktreeRecord,
    keep: PreviewConfigurationFile['name'],
    files: PreviewConfigurationFile[]
  ) {
    const current = await this.readFile(worktree);
    if (
      !current.files ||
      !isDeepStrictEqual(current.files, files) ||
      !files.some((file) => file.name === keep)
    )
      throw new UserFacingError('Configuration changed. Reload before choosing a file.');
    const other = keep === 'preview.yaml' ? 'preview.yml' : 'preview.yaml';
    const source = path.join(worktree.worktreePath, other);
    // Exclusive creation also protects an existing .unused backup.
    await fs.link(source, source + '.unused');
    await fs.unlink(source);
    return this.read(worktree);
  }

  /** Starts the worktree's preview from its file. */
  start(worktree: WorktreeRecord): Promise<ApplicationPreviewSnapshot> {
    return this.withRoot(worktree, (turn) => this.startInTurn(worktree, turn));
  }

  private async startInTurn(worktree: WorktreeRecord, turn: RootTurn): Promise<ApplicationPreviewSnapshot> {
    const name = this.name(worktree);
    if (this.restartReviews.has(name))
      throw new UserFacingError('Finish or cancel the open restart review first.');
    await this.allowWorktree(worktree);
    const current = await this.snapshot(worktree, turn);
    const file = await readPreviewRecipeFile(worktree.worktreePath);
    if (!file)
      throw new UserFacingError(
        'No preview.yaml found. Draft a configuration with the Preview agent.'
      );
    const { sources, spec } = await this.resolve(worktree, file);
    if (sources.some((source) => !source.connected))
      throw new UserFacingError('Connect the listed source folders before starting.');
    if (missingConnections(spec).length)
      throw new UserFacingError(
        `Connect these services in Configuration: ${missingConnections(spec).join(', ')}.`
      );
    return this.startSpec(worktree, turn, spec, file, current);
  }

  /** Starts `spec`, or opens a restart's review where a serving run's folders would be rewritten. */
  private async startSpec(
    worktree: WorktreeRecord,
    turn: RootTurn,
    spec: PreviewSpec,
    file: PreviewConfigurationFile,
    current: ApplicationPreviewSnapshot
  ): Promise<ApplicationPreviewSnapshot> {
    const runtime = await this.host();
    const name = this.name(worktree);
    const description = await runtime.inspect(spec);
    const affected = await this.liveFolderJobs(runtime, spec, name);
    if (current.status?.active && affected.length) {
      this.restartReviews.set(name, {
        id: randomUUID(),
        file,
        spec: structuredClone(spec),
        description,
        expected: expected(current.status),
        affected,
        approved: false
      });
      return this.snapshot(worktree, turn);
    }
    const options = {
      sourceFile: path.join(worktree.worktreePath, file.name),
      expected: expected(current.status)
    };
    const started = current.status?.active
      ? await runtime.replace(name, spec, options)
      : await runtime.start(spec, options);
    const id = started.candidate?.id ?? started.latest?.id;
    if (id) this.submitted.set(id, { file, spec: structuredClone(spec) });
    return this.snapshot(worktree, turn);
  }

  private async liveFolderJobs(runtime: PreviewHost, spec: PreviewSpec, name: string) {
    const affected: RestartReview['affected'] = [];
    if (spec.type === 'environment') {
      const live = (await runtime.list()).filter((preview) => preview.active);
      for (const [job, service] of Object.entries(spec.services)) {
        if (service.type !== 'job') continue;
        const consumers = live.filter((preview) =>
          preview.active!.sources.some(
            (source) =>
              within(source, service.cwd) || within(service.cwd, source)
          )
        );
        if (consumers.length)
          affected.push({
            job,
            directory: service.cwd,
            previews: await Promise.all(
              consumers.map(
                (preview) =>
                  this.options.previewTitle?.(preview.name) ??
                  Promise.resolve(
                    preview.name === name ? 'this preview' : 'another preview'
                  )
              )
            )
          });
      }
    }
    return affected;
  }

  private async diagnose(host: PreviewHost, name: string, status: PreviewStatus, description?: PreviewDescription) {
    const key = [status.latest?.id, status.latest?.state, status.active?.id, status.url].join('\0');
    const cached = this.diagnoses.get(name);
    if (cached?.key === key) return cached.diagnosis;
    const diagnosis = await diagnosePreviewFailure(host, name, status, description);
    this.diagnoses.set(name, { key, diagnosis });
    return diagnosis;
  }

  /**
   * Starts the latest run's configuration again. `assertStartable` refuses an attempt the
   * caller does not own, such as a saved Design capture under the same runtime name.
   */
  async startRetained(worktree: WorktreeRecord, assertStartable: (attemptId: string) => Promise<void>) {
    await this.withRoot(worktree, async () => {
      if (await readPreviewRecipeFile(worktree.worktreePath))
        throw new UserFacingError('preview.yaml exists. Start from the current file.');
      await this.allowWorktree(worktree);
      const host = await this.host();
      const latest = (await this.status(host, this.name(worktree)))?.latest;
      if (!latest)
        throw new UserFacingError('There is no previous configuration to start.');
      await assertStartable(latest.id);
      await host.startAgain(this.name(worktree), latest.id);
    });
    return this.read(worktree);
  }

  /** Runs a step of the preview's latest run again, which a stopped preview's worktree needs as a source root. */
  async rerunJob(worktree: WorktreeRecord, attemptId: string, job: string) {
    await this.withRoot(worktree, async () => {
      await this.allowWorktree(worktree);
      const host = await this.host();
      await host.rerunJob(this.name(worktree), attemptId, job);
    });
    return this.read(worktree);
  }

  async cancel(worktree: WorktreeRecord, id: string) {
    const name = this.name(worktree);
    const restart = this.restartReviews.get(name);
    if (restart?.id === id && !restart.approved) this.restartReviews.delete(name);
    else await (await this.host()).cancel(name, id);
    return this.read(worktree);
  }

  private async secretAvailability(
    host: PreviewHost,
    worktree: WorktreeRecord,
    attemptId: string
  ): Promise<NonNullable<ApplicationPreviewSnapshot['approval']>['secrets']> {
    return this.availability(
      host,
      (await host.describe(this.name(worktree), attemptId)).secrets ?? []
    );
  }

  /** Whether each secret a run names can be bound: the keystore holds it and is unlocked. */
  private async availability(
    host: PreviewHost,
    requirements: SecretRequirement[]
  ): Promise<NonNullable<ApplicationPreviewSnapshot['approval']>['secrets']> {
    if (!requirements.length) return [];
    const vault = host.keystore;
    try {
      const status = await vault.status();
      return await Promise.all(
        requirements.map(async (requirement) => ({
          ...requirement,
          availability: status.state !== 'unlocked' ? status.state : (await vault.has('user', requirement.id)) ? 'available' : 'missing'
        }))
      );
    } catch {
      return requirements.map((requirement) => ({
        ...requirement,
        availability: 'unavailable'
      }));
    }
  }

  async inspectSetup(worktree: WorktreeRecord) {
    const projectDirectory = await fs.realpath(worktree.worktreePath);
    const recommendations: ApplicationPreviewRecommendation[] = [];
    for (const directory of [
      '.',
      'web',
      'client',
      'frontend',
      'app',
      'apps/web'
    ]) {
      const folder = path.resolve(projectDirectory, directory);
      const canonical = await fs.realpath(folder).catch(() => undefined);
      if (!canonical || !within(projectDirectory, canonical)) continue;
      let hasManifest = false;
      for (
        let ancestor = canonical;
        within(projectDirectory, ancestor);
        ancestor = path.dirname(ancestor)
      ) {
        if (
          await fs.lstat(path.join(ancestor, 'package.json')).then(
            () => true,
            () => false
          )
        ) {
          hasManifest = true;
          break;
        }
        if (ancestor === projectDirectory) break;
      }
      if (
        !hasManifest &&
        (await fs.access(path.join(canonical, 'index.html')).then(
          () => true,
          () => false
        ))
      ) {
        recommendations.push({
          type: 'static',
          directory,
          explanation: `Serve index.html and files in ${directory === '.' ? 'the project folder' : directory}. No development command or dependency installation is needed.`
        });
      }
    }
    return { projectDirectory, recommendations, facts: await readPreviewProjectFacts(projectDirectory) };
  }

  async connectSource(
    worktree: WorktreeRecord,
    input: Parameters<
      HostOperations['connectApplicationPreviewSource']
    >[0]
  ) {
    const runtime = await this.host();
    if (!path.isAbsolute(input.directory))
      throw new UserFacingError('Choose an absolute source folder.');
    const directory = await fs.realpath(input.directory);
    if (!(await fs.stat(directory)).isDirectory())
      throw new UserFacingError('Choose an existing folder.');
    const privateRoot = await fs.realpath(this.options.root);
    if (within(privateRoot, directory) || within(directory, privateRoot))
      throw new UserFacingError(
        'Preview private storage cannot be connected as a project folder.'
      );
    const current = await this.read(worktree);
    if (!isDeepStrictEqual(expected(current.status), input.expected))
      throw new UserFacingError(
        'Preview changed. Review the current configuration before connecting.'
      );
    const source = current.fileSources?.find(
      (source) => source.service === input.service
    );
    if (
      !source ||
      (!source.missing && (await fs.realpath(source.directory)) !== directory)
    )
      throw new UserFacingError(
        'The configuration changed. Review its source folders again.'
      );
    await runtime.allowSources([directory], new AbortController().signal);
    const locations =
      this.sourceLocations.get(worktree.repositoryId) ?? new Map();
    locations.set(source.declaration, {
      path: input.directory,
      canonical: directory
    });
    this.sourceLocations.set(worktree.repositoryId, locations);
    return this.read(worktree);
  }

  async approve(worktree: WorktreeRecord, attemptId: string): Promise<void> {
    const name = this.name(worktree);
    const restart = this.restartReviews.get(name);
    if (restart?.id === attemptId && !restart.approved) {
      // The restart starts its replacement from the worktree's source root, in its turn.
      await this.withRoot(worktree, () => this.approveRestart(worktree, restart));
      return;
    }
    const approval = this.approvals.get(name);
    if (!approval || approval.attemptId !== attemptId)
      throw new UserFacingError('This approval is no longer current.');
    const host = await this.host();
    const status = await host.get(name);
    const attempt = [status.candidate, status.latest].find(
      (value) => value?.id === attemptId
    );
    for (const source of attempt?.sources ?? []) {
      if ((await fs.realpath(source).catch(() => undefined)) !== source)
        throw new UserFacingError(
          'A source folder changed since this review. Cancel this attempt, reconnect the folder, and start again.'
        );
    }
    const secrets = await this.secretAvailability(host, worktree, attemptId);
    const blocked = secrets.filter(
      (secret) => secret.availability !== 'available'
    );
    if (blocked.length)
      throw new UserFacingError(
        `Resolve these secrets before approving: ${blocked.map((secret) => `${secret.id} (${secret.availability})`).join(', ')}.`
      );
    if (this.approvals.get(this.name(worktree)) !== approval)
      throw new UserFacingError('This approval is no longer current.');
    await this.assertDatabaseStorageReady(host, approval.spec);
    approval.approve();
  }

  /** Approves a restart's review: stops what serves and starts the reviewed configuration in its place. */
  private async approveRestart(worktree: WorktreeRecord, restart: RestartReview): Promise<void> {
    const name = this.name(worktree);
    // Another approval or a cancel may have settled the review while this waited for its turn.
    if (this.restartReviews.get(name) !== restart || restart.approved)
      throw new UserFacingError('This approval is no longer current.');
    const resolved = await this.resolve(worktree, restart.file);
    if (
      resolved.sources.some((source) => !source.connected) ||
      !isDeepStrictEqual(
        parsePreviewSpec(resolved.spec),
        parsePreviewSpec(restart.spec)
      )
    ) {
      this.restartReviews.delete(name);
      throw new UserFacingError(
        'A source folder changed since this review. Review its connection and start again. The running preview has not been stopped.'
      );
    }
    const host = await this.host();
    const secrets = await this.availability(host, secretReferences(restart.spec));
    if (secrets.some((secret) => secret.availability !== 'available'))
      throw new UserFacingError(
        'Resolve the required secrets before approving this restart.'
      );
    await this.assertDatabaseStorageReady(host, restart.spec);
    // A cancel answered while this checked stands: nothing awaits between this and the approval.
    if (this.restartReviews.get(name) !== restart)
      throw new UserFacingError('This approval is no longer current.');
    restart.approved = true;
    let stopped = false;
    try {
      const status = await host.stop(name, {
        expected: restart.expected
      });
      stopped = true;
      const started = await host.start(
        structuredClone(restart.spec),
        {
          sourceFile: path.join(worktree.worktreePath, restart.file.name),
          expected: expected(status)
        }
      );
      const id = started.candidate?.id ?? started.latest?.id;
      if (id)
        this.submitted.set(id, { file: restart.file, spec: restart.spec });
    } catch (error) {
      this.restartReviews.delete(name);
      const why = error instanceof UserFacingError ? `${error.message} ` : '';
      throw new UserFacingError(
        stopped
          ? `The previous preview stopped, but its replacement could not start. ${why}Resolve the reported requirement, then choose Start preview.`
          : `Preview could not stop for this restart. ${why}Review its current status before retrying.`,
        { cause: error, detail: why ? undefined : error instanceof Error ? error.message : String(error) }
      );
    }
  }

  private async assertDatabaseStorageReady(host: PreviewHost, spec: PreviewSpec): Promise<void> {
    if (
      managedDatabases(spec).length &&
      (await host.keystore.status()).state !== 'unlocked'
    )
      throw new UserFacingError(
        'Unlock secret storage before approving database startup.'
      );
  }

  async open(worktree: WorktreeRecord, attemptId: string, service?: string) {
    const status = await (await this.host()).get(this.name(worktree));
    if (status.active?.id !== attemptId || !status.url)
      throw new UserFacingError('Only the currently serving application can be opened.');
    const url = service
      ? status.active.services?.[service]?.browserUrl
      : status.url;
    if (!url) throw new UserFacingError('This service has no browser endpoint.');
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'http:' ||
      (parsed.hostname !== '127.0.0.1' &&
        !parsed.hostname.endsWith('.localhost')) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== '/' ||
      parsed.port !== new URL(status.url).port
    ) {
      throw new Error(
        'The application endpoint failed the loopback safety check.'
      );
    }
    await this.options.openHost?.openExternal(url);
    return { url, opened: !!this.options.openHost };
  }

  /** The port of each running preview. */
  async ports(): Promise<number[]> {
    return (await (await this.host()).list()).flatMap(({ active, url }) => (active && url ? [Number(new URL(url).port)] : []));
  }

  /** The worktree's task is archived: its preview stops, its data kept for a reopened task. */
  async stopForArchive(worktree: WorktreeRecord): Promise<void> {
    const host = await this.host();
    if (await this.status(host, this.name(worktree))) await host.stop(this.name(worktree));
  }

  async retireWorktree(worktree: WorktreeRecord): Promise<void> {
    const host = await this.host();
    const { status, name } = await this.read(worktree);
    if (!status) {
      await host.releaseSources([
        await canonicalProspectivePath(worktree.worktreePath)
      ]);
      return;
    }
    const stopped = await host.stop(name);
    if (stopped.data)
      throw new UserFacingError(
        'Delete this worktree’s retained data in Preview before deleting its task.'
      );
    await host.releaseSources([
      await canonicalProspectivePath(worktree.worktreePath)
    ]);
    await host.remove(name, stopped.latest?.id ?? null);
  }

  async close(): Promise<void> {
    this.restartReviews.clear();
    this.submitted.clear();
    this.sourceLocations.clear();
    await this.opening?.then((host) => host.close(), () => undefined);
  }

  readonly secrets: PreviewSecretsMethods = {
    has: async ({ id }) => (await this.host()).keystore.has('user', id),
    status: async () => (await this.host()).keystore.status(),
    list: async (input) => {
      const runtime = await this.host();
      const page = await runtime.keystore.list(input);
      const usage: Record<string, string[]> = {};
      for (const status of await runtime.list()) {
        const attempts = [status.active, status.latest].filter(
          (attempt, index, all) =>
            attempt &&
            all.findIndex((value) => value?.id === attempt.id) === index
        );
        for (const attempt of attempts) {
          if (!attempt) continue;
          const description = await runtime.describe(status.name, attempt.id);
          for (const reference of description.secrets ?? []) {
            if (page.ids.includes(reference.id))
              usage[reference.id] = [
                ...new Set([...(usage[reference.id] ?? []), ...attempt.sources])
              ];
          }
        }
      }
      return { ...page, usage };
    },
    unlock: async (input) => (await this.host()).keystore.unlock(input),
    lock: async () => (await this.host()).keystore.lock(),
    remember: async () => (await this.host()).keystore.remember(),
    forget: async () => (await this.host()).keystore.forget(),
    create: async ({ id, value }) => {
      if (!(await (await this.host()).keystore.add('user', id, value)))
        throw new UserFacingError(
          'This secret reference already exists. Use Edit to replace its value.'
        );
    },
    update: async ({ id, value }) => (await this.host()).keystore.update('user', id, value),
    remove: async ({ id }) => {
      await (await this.host()).keystore.remove('user', id);
    }
  };
}

/** Whether the worktree has a preview.yaml (or preview.yml), read or not. */
async function configurationFilePresent(worktreePath: string): Promise<boolean> {
  const found = await Promise.all(
    ['preview.yaml', 'preview.yml'].map((fileName) =>
      fs.lstat(path.join(worktreePath, fileName)).then(
        () => true,
        () => false
      )
    )
  );
  return found.some(Boolean);
}

function expected(status?: PreviewStatus) {
  return {
    active: status?.active?.id ?? null,
    candidate: status?.candidate?.id ?? null,
    latest: status?.latest?.id ?? null
  };
}

function secretReferences(spec: PreviewSpec): SecretRequirement[] {
  const result = new Map<string, SecretRequirement>();
  const visit = (value: unknown, service?: string, key = '') => {
    if (!value || typeof value !== 'object') return;
    if ('secret' in value && typeof value.secret === 'string') {
      const row = result.get(value.secret) ?? {
        id: value.secret,
        selected: false,
        bindings: []
      };
      row.bindings.push({ service, key });
      result.set(row.id, row);
      return;
    }
    for (const [child, entry] of Object.entries(value))
      visit(entry, service, child);
  };
  if (spec.type === 'environment')
    for (const [service, node] of Object.entries(spec.services))
      visit(node, service);
  else visit(spec);
  return [...result.values()];
}

function managedDatabases(spec: PreviewSpec): string[] {
  return spec.type === 'environment'
    ? Object.entries(spec.services)
        .filter(([, node]) => node.type === 'postgres' || node.type === 'redis')
        .map(([id]) => id)
    : [];
}
