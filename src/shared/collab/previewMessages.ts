/**
 * Messages the pointing script in a shared preview sends to the task page. The hub's script
 * clips what it sends to these limits; the task page accepts a message only in exactly these
 * shapes and sizes, because the preview is an untrusted application's page. What a message
 * carries is shown as text. It never acts on a task or instructs an agent.
 */
export interface PreviewConsoleError {
  message: string;
  at: number;
}

export interface PreviewFailedRequest {
  method: string;
  url: string;
  status: number;
  at: number;
}

export interface PointedElement {
  selector: string;
  text: string;
  tag: string;
  path: string;
  consoleErrors: PreviewConsoleError[];
  failedRequests: PreviewFailedRequest[];
}

export type PreviewMessage =
  | { type: 'ready'; path: string }
  | { type: 'pointed'; pointed: PointedElement }
  | { type: 'cancelled' };

export const PREVIEW_MESSAGE_LIMITS = { selector: 1_000, text: 500, tag: 32, path: 2_000, entries: 20, method: 16, url: 2_000 } as const;
const LIMITS = PREVIEW_MESSAGE_LIMITS;
const PREFIX = 'task-monki.preview.';

export function parsePreviewMessage(data: unknown): PreviewMessage | undefined {
  if (!isRecord(data) || data.version !== 1 || typeof data.type !== 'string' || !data.type.startsWith(PREFIX)) return undefined;
  switch (data.type.slice(PREFIX.length)) {
    case 'ready':
      return exactly(data, ['type', 'version', 'path']) && short(data.path, LIMITS.path) ? { type: 'ready', path: data.path } : undefined;
    case 'point-cancelled':
      return exactly(data, ['type', 'version']) ? { type: 'cancelled' } : undefined;
    case 'pointed': {
      const { type: _type, version: _version, ...fields } = data;
      const pointed = parsePointedElement(fields);
      return pointed ? { type: 'pointed', pointed } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * A pointed element in exactly its fields and within the limits, or undefined. A request
 * carries one as its captured context, so the hub and the host check it the same way.
 */
export function parsePointedElement(data: unknown): PointedElement | undefined {
  if (!exactly(data, ['selector', 'text', 'tag', 'path', 'consoleErrors', 'failedRequests'])) return undefined;
  if (!short(data.selector, LIMITS.selector) || !short(data.text, LIMITS.text) || !short(data.tag, LIMITS.tag) || !short(data.path, LIMITS.path)) return undefined;
  const consoleErrors = list(data.consoleErrors, (entry) => exactly(entry, ['message', 'at']) && short(entry.message, LIMITS.text) && isTime(entry.at)
    ? { message: entry.message, at: entry.at } : undefined);
  const failedRequests = list(data.failedRequests, (entry) => exactly(entry, ['method', 'url', 'status', 'at']) &&
    short(entry.method, LIMITS.method) && short(entry.url, LIMITS.url) && Number.isInteger(entry.status) &&
    (entry.status as number) >= 0 && (entry.status as number) <= 599 && isTime(entry.at)
    ? { method: entry.method, url: entry.url, status: entry.status as number, at: entry.at } : undefined);
  if (!consoleErrors || !failedRequests) return undefined;
  return { selector: data.selector, text: data.text, tag: data.tag, path: data.path, consoleErrors, failedRequests };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value);
}

function short(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function list<T>(value: unknown, parse: (entry: Record<string, unknown>) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || value.length > LIMITS.entries) return undefined;
  const parsed: T[] = [];
  for (const entry of value) {
    const item = isRecord(entry) ? parse(entry) : undefined;
    if (!item) return undefined;
    parsed.push(item);
  }
  return parsed;
}
