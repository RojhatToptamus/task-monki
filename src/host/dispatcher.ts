import { pageTaskDetail } from '../core/app/TaskDetailPaging';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import type { ResolvedPreviewRoute } from '../core/design/DesignPreviewRoute';
import { ATTACHMENT_MAX_IMAGE_BYTES, type StageTaskAttachmentBatchRequest } from '../shared/attachments';
import type { DesignCanvasResolvedRoute } from '../shared/designCanvas';
import { assertAttachmentBatch, AttachmentOperationGate } from '../shared/host/attachmentLimits';
import { HostError } from '../shared/host/errors';
import {
  HOST_OPERATIONS,
  isOperationName,
  isRunnerOnly,
  PREVIEW_SECRETS_METHODS,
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
type ServedByHost = 'getTaskDetail' | 'getDesign' | 'getDesignDraft' | 'getDiscourseConversation';
type ServedByService = Exclude<OperationName,
  keyof typeof SECRETS_OPERATIONS | keyof typeof SHELL_OPERATIONS | (typeof RUNNER_ONLY_OPERATIONS)[number] | ServedByHost>;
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
 * route here. Before the host is ready only main's shell operations are admitted, since a
 * recovery cutover can need them during `init`; once it stops, nothing is.
 */
export class HostDispatcher {
  private state: 'starting' | 'ready' | 'stopping' = 'starting';
  private readonly attachments = new AttachmentOperationGate();
  private readonly leases = new Map<string, NonNullable<ResolvedPreviewRoute['networkLease']>>();
  private nextLease = 0;
  private readonly operations: ServiceOperations;

  constructor(
    private readonly service: TaskManagerService,
    private readonly gitHostAccess?: GitHostAccess
  ) {
    this.operations = asOperations(service);
  }

  ready(): void {
    if (this.state === 'starting') this.state = 'ready';
  }

  /** Refuses every later call, then closes the canvas routes main still holds. */
  async stop(): Promise<void> {
    this.state = 'stopping';
    const leases = [...this.leases.values()];
    this.leases.clear();
    await Promise.allSettled(leases.map((lease) => lease.close()));
  }

  async call(op: string, raw: unknown, session: HostSessionKind): Promise<unknown> {
    if (!isOperationName(op)) throw new HostError('NOT_FOUND', `There is no operation ${op}.`);
    const spec = HOST_OPERATIONS[op] as unknown as OperationSpec<unknown, unknown, unknown>;
    if (inputBytes(raw) > spec.maxInputBytes) throw new HostError('INVALID', `The input of ${op} is too large.`);
    const input = spec.parse(raw);
    authorize(spec, session);
    this.admit(spec);
    return this.run(op, input);
  }

  private admit(spec: OperationSpec<unknown, unknown, unknown>): void {
    if (this.state === 'stopping') throw new HostError('HOST_STOPPING', 'Task Monki is stopping.');
    if (this.state === 'starting') throw new HostError('HOST_STARTING', 'Task Monki is starting.', true);
  }

  private async run(op: OperationName, input: unknown): Promise<unknown> {
    if (op === 'resolveDesignCanvasRoute' || op === 'releaseDesignCanvasRoute') return this.shell(op, input);
    if (op === 'getTaskDetail') return this.taskDetail(input as InputOf<'getTaskDetail'>);
    // A Design is read by its id, which the call names in an object.
    if (op === 'getDesign') return this.service.getDesign((input as InputOf<'getDesign'>).designId);
    if (op === 'getDesignDraft') return this.service.getDesignDraft((input as InputOf<'getDesignDraft'>).designId);
    // A conversation too.
    if (op === 'getDiscourseConversation') return this.service.getDiscourseConversation((input as InputOf<'getDiscourseConversation'>).conversationId);
    if (isRunnerOnly(op)) throw new HostError('NOT_FOUND', `This computer does not serve ${op}.`);
    if (Object.hasOwn(PREVIEW_SECRETS_METHODS, op)) {
      const method = PREVIEW_SECRETS_METHODS[op as keyof typeof PREVIEW_SECRETS_METHODS];
      return (this.service.previewSecrets[method] as (value?: unknown) => Promise<unknown>)(input);
    }
    const handler = this.operations[op as ServedByService] as (value?: unknown) => Promise<unknown>;
    const call = () => handler.call(this.service, input);
    const run = this.gitHostAccess ? () => this.gitHostAccess!(op, input, call) : call;
    if (!GATED.has(op)) return run();
    // Attachments carry up to 20 MiB: a batch's size is checked before the service sees it, and
    // only two are in flight at once.
    const bytes = op === 'stageTaskAttachmentBatch' ? assertAttachmentBatch(input as StageTaskAttachmentBatchRequest) : ATTACHMENT_MAX_IMAGE_BYTES;
    return this.attachments.run(bytes, run);
  }

  /** A page of the task's detail: the newest whole runs within 1 MiB. */
  private async taskDetail(input: InputOf<'getTaskDetail'>): Promise<OutputOf<'getTaskDetail'>> {
    const snapshot = await this.service.getTaskDetail(input.taskId);
    return pageTaskDetail(snapshot, input.beforeRunId ? { beforeRunId: input.beforeRunId } : {});
  }

  private async shell(op: keyof typeof SHELL_OPERATIONS, input: unknown): Promise<unknown> {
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
