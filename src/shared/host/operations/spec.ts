import { assertAttachmentBatch } from '../attachmentLimits';
import { fail, record, refuseIdentityFields } from '../validation';
import type { StageTaskAttachmentBatchRequest } from '../../attachments';

/**
 * Who may call an operation. `owner` operations are This computer's owner's alone and never
 * relayed; `shell` ones are Electron main's. The others a hub may call for a person, and grants by
 * the person's rights: `read` a member, `readCode` repository read, `drive` the lease holder who
 * may drive, `create` a member who may drive (before the task exists), `admin` an organization
 * admin, `author` a request's author. This computer's owner holds every class below `shell`.
 */
export type Access = 'owner' | 'shell' | 'read' | 'readCode' | 'drive' | 'create' | 'admin' | 'author';

/** The classes a hub may grant a person. */
export type RemoteAccess = Exclude<Access, 'owner' | 'shell'>;

/**
 * The classes a call on the host is for: before any task (`create`), a person's own connections on a
 * runner (`read`: any member of the runner's team, whatever they read or drive; the runner checks the
 * connection's owner), or the team's connections on a runner (`admin`: an owner or admin of the
 * runner's team).
 */
export type HostCallAccess = Extract<RemoteAccess, 'create' | 'read' | 'admin'>;

/** A call on the host (`RemoteSpec.onHost`): the class it is for. */
export interface HostCall {
  readonly access: HostCallAccess;
}

/**
 * How the hub carries a command for a runner that is offline: `held` until the runner is back
 * (for a day), or `live`, refused then and signed to expire a minute after it was sent, since it
 * would act later on a turn, a question or a preview that may be gone.
 */
export type Delivery = 'live' | 'held';

/** How a hub's client sends an operation, and what it reads back. */
export interface RemoteSpec<R, A = void> {
  /** Commands only. */
  readonly delivery?: (input: R) => Delivery;
  /** Only the hub sends it, composed from what it holds (a request, a deletion): no client may. */
  readonly hubComposed: boolean;
  /**
   * A call on the host, not on a task: it names no task, lease or command id, and is
   * answered by its call, as a read is, never kept or sent again. `access`: the class it is for,
   * which is the operation's own, such as `create`, before any task, about one of the host's
   * repositories.
   */
  readonly onHost?: HostCall;
  /**
   * What of the operation's answer its sender reads through the hub: a command's result, kept with
   * its outcome, or a call on the host's value, checked where it leaves the runner, at
   * the hub and in the client. Without it a command answers only whether it was applied.
   */
  readonly result?: (value: unknown) => A;
}

/** The task or Design an operation acts on, for policies that check rights by it. */
export interface OperationScope {
  taskId?: string;
  designId?: string;
}

declare const OUTPUT: unique symbol;
declare const REMOTE_INPUT: unique symbol;

/** One host operation: what it is, who may call it, and how its input is checked. */
export interface OperationSpec<I, O, R = never, A = void> {
  readonly kind: 'query' | 'command';
  readonly access: Access;
  /** Refused before parsing above this; strings count as UTF-8, binary values by length. */
  readonly maxInputBytes: number;
  /** Structural checks only; an identity claimed inside the input is refused. */
  readonly parse: (input: unknown) => I;
  /** A read the stores alone answer: it runs no program, so it is served while the host still recovers. */
  readonly fromStores: boolean;
  /** Whether this call needs the screen of the host's own computer: a window on another computer cannot make it. */
  readonly needsScreen: (input: unknown) => boolean;
  /** Present exactly when `access` is a remote class. */
  readonly remote?: RemoteSpec<R, A>;
  /** Type only: what the operation answers. */
  readonly [OUTPUT]?: O;
  /** Type only: what a person sends it through a hub. */
  readonly [REMOTE_INPUT]?: R;
}

/**
 * An operation's input limit unless it states one. The largest field a store accepts is 1 MiB
 * (a Design brief, turn or draft), so a whole request gets twice that.
 */
const DEFAULT_MAX_INPUT_BYTES = 2 * 1024 * 1024;
/** An attachment batch: 20 MiB of files and their encoding. */
export const ATTACHMENT_MAX_INPUT_BYTES = 28 * 1024 * 1024;

interface Declared<I> {
  /** Only `shell`: main's own operations. A remote class comes with `remote`. */
  access?: 'shell';
  maxInputBytes?: number;
  parse: (input: unknown) => I;
  needsScreen?: (input: I) => boolean;
}

interface DeclaredQuery<I> extends Declared<I> {
  fromStores?: true;
}

interface RemoteDeclared<R, A> {
  access: RemoteAccess;
  delivery?: Delivery | ((input: R) => Delivery);
  hubComposed?: boolean;
  onHost?: HostCall;
  result?: (value: unknown) => A;
}

/** A read: answers from the host's state and changes nothing. A call on the host may say what of its value crosses the hub. */
export function query<I, O, R = never, A = void>(
  declared: DeclaredQuery<I> & { remote?: Omit<RemoteDeclared<R, A>, 'delivery'> }
): OperationSpec<I, O, R, A> {
  return spec<I, O, R, A>('query', declared);
}

/** A change to the host's state. A remote command says how the hub carries it for an offline runner. */
export function command<I, O, R = never, A = void>(
  declared: Declared<I> & { remote?: RemoteDeclared<R, A> & { delivery: Delivery | ((input: R) => Delivery) } }
): OperationSpec<I, O, R, A> {
  return spec<I, O, R, A>('command', declared);
}

function spec<I, O, R, A>(kind: 'query' | 'command', declared: DeclaredQuery<I> & { remote?: RemoteDeclared<R, A> }): OperationSpec<I, O, R, A> {
  const { remote } = declared;
  const delivery = remote?.delivery;
  // A call on the host is for the operation's own class: the hub and the runner authorize it by either.
  if (remote?.onHost && remote.onHost.access !== remote.access) throw new Error(`A ${remote.access} operation is no call on the host for ${remote.onHost.access}.`);
  return {
    kind,
    access: remote?.access ?? declared.access ?? 'owner',
    maxInputBytes: declared.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES,
    parse: declared.parse,
    fromStores: declared.fromStores === true,
    needsScreen: (declared.needsScreen ?? (() => false)) as (input: unknown) => boolean,
    ...(remote ? {
      remote: {
        ...(delivery ? { delivery: typeof delivery === 'function' ? delivery : () => delivery } : {}),
        hubComposed: remote.hubComposed ?? false,
        ...(remote.onHost ? { onHost: { ...remote.onHost } } : {}),
        ...(remote.result ? { result: remote.result } : {})
      }
    } : {})
  };
}

/** A call on the host, not on a task (`RemoteSpec.onHost`): answered by its call, never leased or kept. */
export function isHostCall(spec: { readonly remote?: { readonly onHost?: unknown } }): boolean {
  return spec.remote?.onHost !== undefined;
}

/** The class a call on the host is for; undefined for any other operation. */
export function hostCallAccess(spec: { readonly remote?: { readonly onHost?: HostCall } }): HostCallAccess | undefined {
  return spec.remote?.onHost?.access;
}

/** Whether a call names a command id, which the runner applies once: a command's, unless it is a call on the host. */
export function carriesCommandId(spec: { readonly kind: 'query' | 'command'; readonly remote?: { readonly onHost?: unknown } }): boolean {
  return spec.kind === 'command' && !isHostCall(spec);
}

/** The ids an object input names. */
export function scopeOfInput(input: unknown): OperationScope {
  if (!input || typeof input !== 'object') return {};
  const value = input as Record<string, unknown>;
  const scope: OperationScope = {};
  if (typeof value.taskId === 'string') scope.taskId = value.taskId;
  if (typeof value.designId === 'string') scope.designId = value.designId;
  return scope;
}

/**
 * The task a remote call acts on: a task's id, or a Design's, which the hub and a runner know as a
 * task of kind DESIGN. A call names one or the other, never both.
 */
export function taskIdOf(scope: OperationScope): string | undefined {
  return scope.taskId ?? scope.designId;
}

/** No input. */
export function none(input: unknown): void {
  if (input !== undefined && input !== null) fail('this operation takes no input');
}

const ID_MAX_CHARACTERS = 4_096;

/** One string: an id, a path or a name. */
export function id(label: string): (input: unknown) => string {
  return (input) => {
    if (typeof input !== 'string' || input.length === 0) fail(`${label} must be a non-empty string`);
    if (input.length > ID_MAX_CHARACTERS) fail(`${label} is too long`);
    return input;
  };
}

/**
 * One request object, claiming no identity among its own fields; what those fields hold, such as
 * a discussion's author or an agent's form, is the service's to check.
 */
export function object<T>(label: string): (input: unknown) => T {
  return (input) => {
    const value = record(input, label);
    refuseIdentityFields(value);
    return value as T;
  };
}

/** A request object that may be left out. */
export function optionalObject<T>(label: string): (input: unknown) => T | undefined {
  const parse = object<T>(label);
  return (input) => (input === undefined || input === null ? undefined : parse(input));
}

/** An attachment batch, within the attachment limits before the service sees it. */
export function attachmentBatch(input: unknown): StageTaskAttachmentBatchRequest {
  const batch = object<StageTaskAttachmentBatchRequest>('the attachment batch')(input);
  assertAttachmentBatch(batch);
  return batch;
}

/** The size an input counts against `maxInputBytes`: UTF-8 for text, length for binary values. */
export function inputBytes(value: unknown, depth = 0): number {
  if (depth > 32) fail('it is nested too deeply');
  if (value === undefined || value === null) return 0;
  if (typeof value === 'string') return utf8Length(value);
  if (typeof value === 'number' || typeof value === 'boolean') return 8;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + inputBytes(item, depth + 1), 0);
  if (typeof value === 'object') {
    let sum = 0;
    for (const [key, item] of Object.entries(value)) sum += utf8Length(key) + inputBytes(item, depth + 1);
    return sum;
  }
  return 0;
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}
