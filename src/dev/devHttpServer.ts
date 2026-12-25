import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { TaskCreationRequestError } from '../core/storage/SqliteTaskStore';
import { ImportPreviewError } from '../core/git/ImportPreview';
import { PreviewFailure } from '../core/preview/PreviewFailure';
import { RemoteWorkError } from '../core/remote/RemoteWorkError';
import { projectAppUpdateEventForClient } from '../host/events';
import type { Host } from '../host/composeHost';
import type { AppUpdateEvent } from '../shared/contracts';
import { ATTACHMENT_MAX_TOTAL_BYTES } from '../shared/attachments';
import { AttachmentBatchError, AttachmentLimitError } from '../shared/host/attachmentLimits';
import { decodeBinary, encodeBinary } from '../shared/host/codec';
import { HOST_ERROR_STATUS, HostError } from '../shared/host/errors';
import { SECRETS_OPERATIONS } from '../shared/host/operations';
import { UserFacingError } from '../shared/userFacingError';
import {
  authorizeDevApiRequest,
  DEFAULT_MAX_JSON_BODY_BYTES,
  DevApiHttpError,
  readBoundedJson,
  type DevApiAuthorizationFailure,
  type DevApiSecurityConfig
} from './devApiSecurity';

const MAX_HEADER_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;
const HEADERS_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_EVENT_STREAM_CLIENTS = 8;
const DEFAULT_MAX_EVENT_STREAM_BUFFER_BYTES = 64 * 1024;
/** An attachment batch's bytes travel base64-encoded in its JSON body. */
const ATTACHMENT_BATCH_MAX_JSON_BYTES = Math.ceil(ATTACHMENT_MAX_TOTAL_BYTES * 4 / 3) + 64 * 1024;
const OPERATION_PATH = /^\/api\/ops\/([A-Za-z]+(?:\.[A-Za-z]+)?)$/u;

export interface DevHttpServerOptions {
  host: Pick<Host, 'dispatcher' | 'events'>;
  security: DevApiSecurityConfig;
  /** The development host's own folder picker; the desktop's is a native dialog. */
  chooseRepositoryFolder(): Promise<string | undefined>;
  maxJsonBodyBytes?: number;
  maxEventStreamClients?: number;
  maxEventStreamBufferBytes?: number;
  logger?: Pick<Console, 'error'>;
}

export interface DevHttpServer {
  server: http.Server;
  closeEventStreams(): void;
  dispose(): void;
}

interface StructuredErrorBody {
  error: {
    code: string;
    message: string;
    retryable: boolean;
    requestId: string;
  };
}

/**
 * The development host's HTTP surface for the browser: every host operation at
 * `POST /api/ops/:op` with `{input}`, answered `{value}`, and the host's events at
 * `GET /api/events`. Loopback only, behind the token lease and the Host and Origin checks.
 */
export function createDevHttpServer(options: DevHttpServerOptions): DevHttpServer {
  const clients = new Set<http.ServerResponse>();
  const logger = options.logger ?? console;
  const maxJsonBodyBytes = options.maxJsonBodyBytes ?? DEFAULT_MAX_JSON_BODY_BYTES;
  const maxEventStreamClients = options.maxEventStreamClients ?? DEFAULT_MAX_EVENT_STREAM_CLIENTS;
  const maxEventStreamBufferBytes = options.maxEventStreamBufferBytes ?? DEFAULT_MAX_EVENT_STREAM_BUFFER_BYTES;
  let disposed = false;

  const sendEventFrame = (response: http.ServerResponse, frame: string, frameBytes: number): void => {
    if (response.destroyed || response.writableEnded) {
      clients.delete(response);
      return;
    }
    const writableLimit = Math.min(maxEventStreamBufferBytes, response.writableHighWaterMark);
    if (
      frameBytes > maxEventStreamBufferBytes ||
      response.writableLength + frameBytes > writableLimit ||
      !response.write(frame)
    ) {
      clients.delete(response);
      response.destroy();
    }
  };

  const unsubscribe = options.host.events.on((event) => {
    const frame = createDevEventStreamFrame(event);
    const frameBytes = Buffer.byteLength(frame);
    for (const client of clients) sendEventFrame(client, frame, frameBytes);
  });

  const server = http.createServer({ maxHeaderSize: MAX_HEADER_BYTES }, (request, response) => {
    void route(request, response).catch((error: unknown) => {
      const requestId = randomUUID();
      logger.error(`Dev API request ${requestId} failed outside the route handler.`, error);
      sendError(response, requestId, internalError());
    });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  async function route(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const requestId = randomUUID();
    const authorizationFailure = authorizeDevApiRequest(request, options.security);
    if (authorizationFailure) {
      sendError(response, requestId, authorizationFailureError(authorizationFailure));
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');

    if (request.method === 'GET' && url.pathname === '/api/events') {
      if (clients.size >= maxEventStreamClients) {
        sendError(response, requestId, new DevApiHttpError(429, 'EVENT_STREAM_LIMIT', 'Too many development event streams are open.', true));
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-request-id': requestId
      });
      if (!response.write(': connected\n\n')) {
        response.destroy();
        return;
      }
      clients.add(response);
      const removeClient = () => clients.delete(response);
      request.on('close', removeClient);
      response.on('close', removeClient);
      return;
    }

    try {
      if (request.method === 'POST' && url.pathname === '/api/native/chooseRepositoryFolder') {
        sendJson(response, requestId, 200, { value: (await options.chooseRepositoryFolder()) ?? null });
        return;
      }
      const op = request.method === 'POST' ? OPERATION_PATH.exec(url.pathname)?.[1] : undefined;
      // The preview keystore stays on the desktop: the development host does not serve it over
      // HTTP.
      if (!op || Object.hasOwn(SECRETS_OPERATIONS, op)) {
        sendError(response, requestId, new DevApiHttpError(404, 'NOT_FOUND', 'Not found.'));
        return;
      }
      const body = await readBoundedJson(request, op === 'stageTaskAttachmentBatch' ? ATTACHMENT_BATCH_MAX_JSON_BYTES : maxJsonBodyBytes);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'input')) {
        throw new DevApiHttpError(400, 'INVALID_REQUEST', 'The request body must be {"input": …}.');
      }
      let input: unknown;
      try {
        input = decodeBinary((body as { input?: unknown }).input);
      } catch {
        throw new DevApiHttpError(400, 'INVALID_REQUEST', 'A binary value in the request is invalid.');
      }
      const value = await options.host.dispatcher.call(op, input, 'renderer');
      // A void operation answers {}; null stays null.
      sendJson(response, requestId, 200, { value: encodeBinary(value) });
    } catch (error) {
      const safeError = toSafeHttpError(error);
      if (safeError) {
        sendError(response, requestId, safeError);
        return;
      }
      logger.error(`Dev API request ${requestId} failed.`, error);
      sendError(response, requestId, internalError());
    }
  }

  return {
    server,
    closeEventStreams() {
      for (const client of clients) client.destroy();
      clients.clear();
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        unsubscribe();
      }
    }
  };
}

export function createDevEventStreamFrame(event: AppUpdateEvent): string {
  const signal = projectAppUpdateEventForClient(event);
  return `event: update\ndata: ${JSON.stringify(signal)}\n\n`;
}

function internalError(): DevApiHttpError {
  return new DevApiHttpError(500, 'INTERNAL_ERROR', 'The development API could not complete the request.', true);
}

function sendJson(response: http.ServerResponse, requestId: string, statusCode: number, body: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-request-id': requestId
  });
  response.end(JSON.stringify(body));
}

function sendError(response: http.ServerResponse, requestId: string, error: DevApiHttpError): void {
  const body: StructuredErrorBody = {
    error: { code: error.code, message: error.message, retryable: error.retryable, requestId }
  };
  sendJson(response, requestId, error.statusCode, body);
}

function authorizationFailureError(failure: DevApiAuthorizationFailure): DevApiHttpError {
  switch (failure) {
    case 'NOT_READY':
      return new DevApiHttpError(503, 'DEV_API_STARTING', 'The development API is still starting.', true);
    case 'UNAUTHORIZED':
      return new DevApiHttpError(401, 'UNAUTHORIZED', 'Development API authentication failed.');
    case 'INVALID_HOST':
      return new DevApiHttpError(403, 'INVALID_HOST', 'The request host is not allowed.');
    case 'INVALID_ORIGIN':
      return new DevApiHttpError(403, 'INVALID_ORIGIN', 'The request origin is not allowed.');
    case 'INVALID_FETCH_SITE':
      return new DevApiHttpError(403, 'INVALID_FETCH_SITE', 'Cross-site requests are not allowed.');
  }
}

/** The host's refusals and the service's errors a person can act on, as statuses; anything else stays private. */
function toSafeHttpError(error: unknown): DevApiHttpError | undefined {
  if (error instanceof DevApiHttpError) return error;
  if (error instanceof HostError) {
    return new DevApiHttpError(HOST_ERROR_STATUS[error.code], error.code, error.message, error.retryable);
  }
  if (error instanceof AttachmentLimitError) {
    return new DevApiHttpError(429, 'ATTACHMENT_OPERATION_LIMIT', error.message, true);
  }
  if (error instanceof AttachmentBatchError) {
    return new DevApiHttpError(400, 'ATTACHMENT_INVALID_REQUEST', error.message, false);
  }
  if (error instanceof ImportPreviewError) {
    return new DevApiHttpError(400, 'INVALID_IMPORT_COMPARISON', error.message);
  }
  // GitHub and GitLab failures the person can act on; their messages carry no credentials.
  if (error instanceof RemoteWorkError) {
    return new DevApiHttpError(error.code === 'NOT_FOUND' ? 404 : error.code === 'FAILED' ? 502 : 409, `REMOTE_${error.code}`, error.message);
  }
  if (error instanceof TaskCreationRequestError) {
    return new DevApiHttpError(error.httpStatus, error.code, error.message);
  }
  // Expired run logs are an ordinary state the Logs view names; the desktop host passes this message through too.
  if (error instanceof PreviewFailure && error.code === 'ATTEMPT_EXPIRED') {
    return new DevApiHttpError(410, error.code, error.message);
  }
  if (
    error instanceof Error &&
    error.name === 'AttachmentStoreError' &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^ATTACHMENT_[A-Z_]+$/u.test(error.code) &&
    'httpStatus' in error &&
    typeof error.httpStatus === 'number' &&
    [400, 404, 409, 413, 507].includes(error.httpStatus)
  ) {
    return new DevApiHttpError(error.httpStatus, error.code, error.message);
  }
  if (
    error instanceof Error &&
    error.name === 'AgentAttachmentDeliveryError' &&
    'code' in error &&
    typeof error.code === 'string' &&
    [
      'INVALID_ATTACHMENT_DELIVERY',
      'ATTACHMENT_MISSING',
      'ATTACHMENT_NOT_REGULAR',
      'ATTACHMENT_NOT_READ_ONLY',
      'ATTACHMENT_SIZE_MISMATCH',
      'ATTACHMENT_HASH_MISMATCH',
      'ATTACHMENT_READ_ISOLATION_UNAVAILABLE',
      'ATTACHMENTS_REQUIRE_MANAGED_SANDBOX'
    ].includes(error.code)
  ) {
    return new DevApiHttpError(error.code === 'INVALID_ATTACHMENT_DELIVERY' ? 400 : 409, error.code, error.message);
  }
  if (error instanceof UserFacingError) return new DevApiHttpError(409, 'FAILED', error.message);
  return undefined;
}
