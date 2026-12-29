import { pageTaskDetail } from '../core/app/TaskDetailPaging';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import type { ResolvedPreviewRoute } from '../core/design/DesignPreviewRoute';
import { ATTACHMENT_MAX_IMAGE_BYTES, type StageTaskAttachmentBatchRequest } from '../shared/attachments';
import type { RunOutputPayload } from '../shared/contracts';
import { agentMessageText } from '../shared/liveWords';
import type { DesignCanvasResolvedRoute } from '../shared/designCanvas';
import { assertAttachmentBatch, AttachmentOperationGate } from '../shared/host/attachmentLimits';
import { HostError } from '../shared/host/errors';
import {
  BOTS_OPERATIONS,
  HOST_OPERATIONS,
  isOperationName,
  isRunnerOnly,
  PREVIEW_SECRETS_METHODS,
  type BotOperations,
  type HostOperations,
  type InputOf,
  type OperationName,
  type OperationSpec,
  type OutputOf,
  type RUNNER_ONLY_OPERATIONS,
  type SECRETS_OPERATIONS,
  type SHELL_OPERATIONS
} from '../shared/host/operations';
import { inputBytes } from '../shared/host/operations/spec';
import { authorize, type HostSessionKind } from './policy';

/** Served by the host itself rather than the service method of the same name. */
type ServedByHost = 'getTaskDetail' | 'getDesign' | 'getDesignDraft';
type ServedByService = Exclude<OperationName,
  keyof typeof BOTS_OPERATIONS | keyof typeof SECRETS_OPERATIONS | keyof typeof SHELL_OPERATIONS | (typeof RUNNER_ONLY_OPERATIONS)[number] | ServedByHost>;
type ServiceOperations = Pick<HostOperations, ServedByService>;
// The service implements every operation it serves as the catalogue types it: a change to
// either that disagrees fails to compile here.
const asOperations = (service: TaskManagerService): ServiceOperations => service;

/**
 * Runs a call that may reach a Git host with the access its place lends for it (This computer's);
 * `run` is the call itself.
 */
export type GitHostAccess = (op: string, input: unknown, run: () => Promise<unknown>) => Promise<unknown>;

/** Attachment bytes: at most two operations and 20 MiB in flight; another is refused. */
const GATED: ReadonlySet<OperationName> = new Set(['stageTaskAttachmentBatch', 'readTaskAttachment', 'readDesignDraftAttachment']);

/**
 * Serves the host's operations, in order: look the operation up, check its input's size,
 * parse it, authorize the session for its access class, admit it by the host's state, and run
 * it. Calls run concurrently: a Design cutover waits on main while main resolves the canvas
 * route here. Once the stores are open, what reads only them (`OperationSpec.fromStores`) is
 * answered; every other call waits in its place until the host recovered. Before that, and once
 * the host stops, nothing is admitted.
 */
export class HostDispatcher {
  private state: 'starting' | 'recovering' | 'ready' | 'stopping' = 'starting';
  private settle!: () => void;
  /** Resolves when recovery ends, or when the host stops before it did. */
  private readonly recovered = new Promise<void>((resolve) => { this.settle = resolve; });
  private readonly attachments = new AttachmentOperationGate();
  private readonly leases = new Map<string, NonNullable<ResolvedPreviewRoute['networkLease']>>();
  private nextLease = 0;
  private readonly operations: ServiceOperations;

  constructor(
    private readonly service: TaskManagerService,
    private readonly gitHostAccess?: GitHostAccess,
    /** The bots of this host, where it has any. */
    private readonly bots?: Partial<BotOperations>
  ) {
    this.operations = asOperations(service);
  }

  /** The stores are open, and recovery begins. */
  open(): void {
    if (this.state === 'starting') this.state = 'recovering';
  }

  ready(): void {
    if (this.state !== 'stopping') this.state = 'ready';
    this.settle();
  }

  /** Refuses every later call, then closes the canvas routes main still holds. */
  async stop(): Promise<void> {
    this.state = 'stopping';
    this.settle();
    const leases = [...this.leases.values()];
    this.leases.clear();
    await Promise.allSettled(leases.map((lease) => lease.close()));
  }

  async call(op: string, raw: unknown, session: HostSessionKind): Promise<unknown> {
    if (!isOperationName(op)) throw new HostError('NOT_FOUND', `There is no operation ${op}.`);
    const spec = HOST_OPERATIONS[op] as unknown as OperationSpec<unknown, unknown, unknown>;
    if (inputBytes(raw) > spec.maxInputBytes) throw new HostError('INVALID', `The input of ${op} is too large.`);
    const input = spec.parse(raw);
    authorize(spec, session, input);
    if (this.state === 'recovering' && !spec.fromStores) await this.recovered;
    this.admit();
    return this.run(op, input);
  }

  private admit(): void {
    if (this.state === 'stopping') throw new HostError('HOST_STOPPING', 'Task Monki is stopping.');
    if (this.state === 'starting') throw new HostError('HOST_STARTING', 'Task Monki is starting.', true);
  }

  private async run(op: OperationName, input: unknown): Promise<unknown> {
    if (op === 'resolveDesignCanvasRoute' || op === 'releaseDesignCanvasRoute') return this.shell(op, input);
    if (op === 'buildServerProgram') return this.service.buildServerProgram(input as InputOf<'buildServerProgram'>);
    if (op === 'answerServerStep') {
      const answer = () => this.service.answerServerStep(input as InputOf<'answerServerStep'>);
      return this.gitHostAccess ? this.gitHostAccess(op, input, answer) : answer();
    }
    if (op === 'getTaskDetail') return this.taskDetail(input as InputOf<'getTaskDetail'>);
    // A Design is read by its id, which the call names in an object.
    if (op === 'getDesign') return this.service.getDesign((input as InputOf<'getDesign'>).designId);
    if (op === 'getDesignDraft') return this.service.getDesignDraft((input as InputOf<'getDesignDraft'>).designId);
    if (isRunnerOnly(op)) throw new HostError('NOT_FOUND', `This computer does not serve ${op}.`);
    if (Object.hasOwn(PREVIEW_SECRETS_METHODS, op)) {
      const method = PREVIEW_SECRETS_METHODS[op as keyof typeof PREVIEW_SECRETS_METHODS];
      return (this.service.previewSecrets[method] as (value?: unknown) => Promise<unknown>)(input);
    }
    if (Object.hasOwn(BOTS_OPERATIONS, op)) return this.bot(op as keyof BotOperations, input);
    const handler = this.operations[op as ServedByService] as (value?: unknown) => Promise<unknown>;
    const call = () => handler.call(this.service, input);
    const run = this.gitHostAccess ? () => this.gitHostAccess!(op, input, call) : call;
    if (!GATED.has(op)) return run();
    // Attachments carry up to 20 MiB: a batch's size is checked before the service sees it, and
    // only two are in flight at once.
    const bytes = op === 'stageTaskAttachmentBatch' ? assertAttachmentBatch(input as StageTaskAttachmentBatchRequest) : ATTACHMENT_MAX_IMAGE_BYTES;
    return this.attachments.run(bytes, run);
  }

  private bot(op: keyof BotOperations, input: unknown): Promise<unknown> {
    if (!this.bots && op === 'listBots') return Promise.resolve(undefined);
    const handler = this.bots?.[op] as ((value?: unknown) => Promise<unknown>) | undefined;
    if (!handler) throw new HostError('NOT_FOUND', `This host does not serve ${op}.`);
    const call = () => handler.call(this.bots, input);
    return this.gitHostAccess ? this.gitHostAccess(op, input, call) : call();
  }

  /** A page of the task's detail: the newest whole runs within 1 MiB. */
  private async taskDetail(input: InputOf<'getTaskDetail'>): Promise<OutputOf<'getTaskDetail'>> {
    if (input.beforeRunId) return pageTaskDetail(await this.service.getTaskDetail(input.taskId), { beforeRunId: input.beforeRunId });
    // Taken before the records: words that a record stores meanwhile stand in both, and never in neither.
    const written = this.service.events.liveOutput.soFar(input.taskId);
    const snapshot = await this.service.getTaskDetail(input.taskId);
    const liveOutput = written.filter(({ runId, payload }) => {
      const { itemId, text } = payload as RunOutputPayload;
      return agentMessageText(snapshot.agentItems.find((item) => item.runId === runId && item.providerItemId === itemId)) !== text;
    });
    return { ...pageTaskDetail(snapshot), liveOutput };
  }

  private async shell(op: 'resolveDesignCanvasRoute' | 'releaseDesignCanvasRoute', input: unknown): Promise<unknown> {
    if (op === 'releaseDesignCanvasRoute') {
      const leaseId = input as InputOf<'releaseDesignCanvasRoute'>;
      const lease = this.leases.get(leaseId);
      this.leases.delete(leaseId);
      await lease?.close();
      return undefined;
    }
    const route = await this.service.resolveDesignCanvasRoute(input as InputOf<'resolveDesignCanvasRoute'>);
    const { networkLease, ...rest } = route;
    if (!networkLease) return rest satisfies DesignCanvasResolvedRoute;
    if (this.state === 'stopping') {
      await networkLease.close();
      throw new HostError('HOST_STOPPING', 'Task Monki is stopping.');
    }
    const leaseId = `canvas-${++this.nextLease}`;
    this.leases.set(leaseId, networkLease);
    return { ...rest, networkLease: { proxyUrl: networkLease.proxyUrl, leaseId } } satisfies DesignCanvasResolvedRoute;
  }
}
