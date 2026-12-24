import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import { AppEventBus } from '../core/runner/AppEventBus';
import { TaskCreationRequestError } from '../core/storage/SqliteTaskStore';
import { HostDispatcher } from '../host/dispatcher';
import { DEV_API_TOKEN_HEADER, devRendererOrigin, type DevApiSecurityConfig } from './devApiSecurity';
import { createDevEventStreamFrame, createDevHttpServer, type DevHttpServer, type DevHttpServerOptions } from './devHttpServer';

interface RunningServer {
  devServer: DevHttpServer;
  baseUrl: string;
  headers: Record<string, string>;
  events: AppEventBus;
  dispatcher: HostDispatcher;
}

const runningServers: RunningServer[] = [];

describe('development HTTP server', () => {
  afterEach(async () => {
    await Promise.all(runningServers.splice(0).map(stopServer));
  });

  it('requires proxy authentication and emits no permissive CORS headers', async () => {
    const running = await startServer();

    const unauthenticated = await call(running, 'getAppSettings', undefined, { headers: {} });
    expect(unauthenticated.status).toBe(401);
    await expect(unauthenticated.json()).resolves.toMatchObject({ error: { code: 'UNAUTHORIZED', retryable: false } });

    const authenticated = await call(running, 'getAppSettings');
    expect(authenticated.status).toBe(200);
    expect(authenticated.headers.get('access-control-allow-origin')).toBeNull();
    expect(authenticated.headers.get('cache-control')).toBe('no-store');
    await expect(authenticated.json()).resolves.toEqual({ value: { theme: 'device' } });
  });

  it('returns a retryable 503 during the listen-to-token startup window', async () => {
    const running = await startServer({}, { token: '' });
    const response = await call(running, 'getAppSettings');
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'DEV_API_STARTING', retryable: true } });
  });

  it('forwards only the named operation, with its input, to the service once authenticated', async () => {
    const saveAgentProfile = vi.fn(async () => ({}));
    const deleteAgentProfile = vi.fn(async () => ({}));
    const running = await startServer({ saveAgentProfile, deleteAgentProfile });
    const profile = { name: 'Testing', description: '', instructions: 'Inspect the actual result.\n' };
    for (const [op, input, handler] of [['saveAgentProfile', profile, saveAgentProfile], ['deleteAgentProfile', 'profile-id', deleteAgentProfile]] as const) {
      expect((await call(running, op, input, { headers: { 'content-type': 'application/json' } })).status).toBe(401);
      expect(handler).not.toHaveBeenCalled();
      expect((await call(running, op, input)).status).toBe(200);
      expect(handler).toHaveBeenCalledExactlyOnceWith(input);
    }
    expect(saveAgentProfile).toHaveBeenCalledTimes(1);
  });

  it('rejects hostile origins and cross-site browser requests even with the proxy token', async () => {
    const running = await startServer();

    const hostileOrigin = await call(running, 'getAppSettings', undefined, { headers: { ...running.headers, origin: 'https://evil.test' } });
    expect(hostileOrigin.status).toBe(403);
    await expect(hostileOrigin.json()).resolves.toMatchObject({ error: { code: 'INVALID_ORIGIN' } });

    const crossSite = await call(running, 'getAppSettings', undefined, { headers: { ...running.headers, 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    await expect(crossSite.json()).resolves.toMatchObject({ error: { code: 'INVALID_FETCH_SITE' } });
  });

  it('accepts bounded {input} JSON and rejects unsupported, malformed, oversized and differently shaped bodies', async () => {
    const updateAppSettings = vi.fn(async (input: unknown) => input);
    const running = await startServer({ updateAppSettings }, { maxJsonBodyBytes: 64 });
    const post = (body: string, contentType = 'application/json') =>
      fetch(`${running.baseUrl}/api/ops/updateAppSettings`, { method: 'POST', headers: { ...running.headers, 'content-type': contentType }, body });

    const accepted = await post(JSON.stringify({ input: { theme: 'dark' } }));
    expect(accepted.status).toBe(200);
    expect(updateAppSettings).toHaveBeenCalledWith({ theme: 'dark' });

    const unsupported = await post('{}', 'text/plain');
    expect(unsupported.status).toBe(415);
    await expect(unsupported.json()).resolves.toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } });

    const malformed = await post('{');
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'INVALID_JSON' } });

    const oversized = await post(JSON.stringify({ input: { value: 'x'.repeat(100) } }));
    expect(oversized.status).toBe(413);
    await expect(oversized.json()).resolves.toMatchObject({ error: { code: 'REQUEST_BODY_TOO_LARGE' } });

    const reshaped = await post(JSON.stringify({ theme: 'dark' }));
    expect(reshaped.status).toBe(400);
    await expect(reshaped.json()).resolves.toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(updateAppSettings).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown operation, a shell operation and calls before the host is ready, without reaching the service', async () => {
    const resolveDesignCanvasRoute = vi.fn(async () => ({}));
    const getAppSettings = vi.fn(async () => ({}));
    const running = await startServer({ resolveDesignCanvasRoute, getAppSettings }, { ready: false });

    const starting = await call(running, 'getAppSettings');
    expect(starting.status).toBe(503);
    await expect(starting.json()).resolves.toMatchObject({ error: { code: 'HOST_STARTING', retryable: true } });
    running.dispatcher.ready();

    const unknown = await call(running, 'deleteEverything');
    expect(unknown.status).toBe(404);
    await expect(unknown.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } });
    // An input the operation's parser refuses is a bad request, not a missing operation.
    const malformed = await call(running, 'getTaskDetail', { taskId: 'task-1' });
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'INVALID' } });

    const shell = await call(running, 'resolveDesignCanvasRoute', { taskId: 'task-1', generationId: 'g', routeId: 'r' });
    expect(shell.status).toBe(403);
    await expect(shell.json()).resolves.toMatchObject({ error: { code: 'NOT_AUTHORIZED' } });

    expect(resolveDesignCanvasRoute).not.toHaveBeenCalled();
    expect(getAppSettings).not.toHaveBeenCalled();
  });

  it('never serves preview secrets: the development host does not unlock the keystore', async () => {
    const unlock = vi.fn(async () => ({ state: 'unlocked' }));
    const list = vi.fn(async () => []);
    const running = await startServer({ previewSecrets: { unlock, list } });
    for (const op of ['unlockPreviewSecrets', 'listPreviewSecrets', 'previewSecrets.list']) {
      expect((await call(running, op, { password: 'a password' })).status).toBe(404);
    }
    expect(unlock).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('carries binary values as {$bytes} both ways: an attachment staged and one read back', async () => {
    let staged: ArrayBuffer | undefined;
    const stageTaskAttachmentBatch = vi.fn(async (input: { attachments: Array<{ bytes: ArrayBuffer }> }) => {
      staged = input.attachments[0]!.bytes;
      return { id: 'draft-1', attachments: [] };
    });
    const readTaskAttachment = vi.fn(async () => ({ attachmentId: 'a-1', bytes: new Uint8Array([104, 105]).buffer }));
    const running = await startServer({ stageTaskAttachmentBatch, readTaskAttachment });

    const stage = await call(running, 'stageTaskAttachmentBatch', {
      attachments: [{ clientToken: 'client-token-http-0001', displayName: 'notes.txt', bytes: { $bytes: 'aGk=' } }]
    });
    expect(stage.status).toBe(200);
    expect(staged).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(staged!).toString()).toBe('hi');

    const read = await call(running, 'readTaskAttachment', { draftId: 'draft-1', attachmentId: 'a-1' });
    await expect(read.json()).resolves.toEqual({ value: { attachmentId: 'a-1', bytes: { $bytes: 'aGk=' } } });

    const invalid = await call(running, 'stageTaskAttachmentBatch', { attachments: [{ clientToken: 'x', displayName: 'n', bytes: { $bytes: '!!' } }] });
    expect(invalid.status).toBe(400);
    const notBytes = await call(running, 'stageTaskAttachmentBatch', { attachments: [{ clientToken: 'client-token-http-0003', displayName: 'n', bytes: 'aGk=' }] });
    expect(notBytes.status).toBe(400);
    await expect(notBytes.json()).resolves.toMatchObject({ error: { code: 'ATTACHMENT_INVALID_REQUEST' } });
    expect(stageTaskAttachmentBatch).toHaveBeenCalledTimes(1);
  });

  it('bounds concurrent attachment operations with a structured retryable error', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stageTaskAttachmentBatch = vi.fn(async () => {
      await blocked;
      return { id: 'draft-1', attachments: [] };
    });
    const readDesignDraftAttachment = vi.fn(async () => ({ bytes: new ArrayBuffer(1) }));
    const running = await startServer({ stageTaskAttachmentBatch, readDesignDraftAttachment });
    const upload = (token: string) => call(running, 'stageTaskAttachmentBatch', { attachments: [{ clientToken: token, displayName: 'notes.txt', bytes: { $bytes: 'YQ==' } }] });
    const first = upload('client-token-http-0101');
    const second = upload('client-token-http-0102');
    await vi.waitFor(() => expect(stageTaskAttachmentBatch).toHaveBeenCalledTimes(2));

    const third = await upload('client-token-http-0103');
    expect(third.status).toBe(429);
    await expect(third.json()).resolves.toMatchObject({ error: { code: 'ATTACHMENT_OPERATION_LIMIT', retryable: true } });
    // A Design draft's attachment is read under the same limit.
    const draftRead = await call(running, 'readDesignDraftAttachment', { designId: 'design-1', attachmentId: 'a-1' });
    expect(draftRead.status).toBe(429);
    expect(readDesignDraftAttachment).not.toHaveBeenCalled();

    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
  });

  it('returns a structured 409 when a task creation token is reused differently', async () => {
    const running = await startServer({
      createTask: vi.fn(async () => {
        throw new TaskCreationRequestError('TASK_CREATION_CONFLICT', 'This task creation retry token was already used for a different request.', 409);
      })
    });
    const response = await call(running, 'createTask', { title: 'Changed task', prompt: 'Changed request.', repositoryId: 'repository-1', creationToken: 'task-create-http-conflict-0001' });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'TASK_CREATION_CONFLICT', message: 'This task creation retry token was already used for a different request.', retryable: false }
    });
  });

  it('keeps internal failures and paths out of structured responses', async () => {
    const logger = { error: vi.fn() };
    const running = await startServer({ addRepository: vi.fn(() => { throw new Error('Failed at /Users/private/secret.txt'); }) }, { logger });

    const response = await call(running, 'addRepository', '/private/secret');
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: { code: string; message: string; requestId: string; retryable: boolean } };
    expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'The development API could not complete the request.', retryable: true });
    expect(JSON.stringify(body)).not.toContain('/Users/private');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(body.error.requestId), expect.any(Error));
  });

  it('serves the development host\'s own folder picker beside the operations', async () => {
    const running = await startServer({}, { chooseRepositoryFolder: async () => '/tmp/chosen' });
    const response = await fetch(`${running.baseUrl}/api/native/chooseRepositoryFolder`, {
      method: 'POST', headers: { ...running.headers, 'content-type': 'application/json' }, body: '{}'
    });
    await expect(response.json()).resolves.toEqual({ value: '/tmp/chosen' });
  });

  it('authenticates SSE, streams events, and removes wildcard CORS', async () => {
    const running = await startServer();
    const response = await fetch(`${running.baseUrl}/api/events`, { headers: running.headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain(': connected');
    running.events.emit({ type: 'projection.updated', taskId: 'task-1', payload: { source: 'test' }, at: '2026-07-10T00:00:00.000Z' });
    const event = decoder.decode((await reader.read()).value);
    expect(event).toContain('event: update');
    expect(event).toContain('task-1');
    await reader.cancel();
  });

  it('bounds concurrent SSE clients and rejects excess streams', async () => {
    const running = await startServer({}, { maxEventStreamClients: 1 });
    const first = await fetch(`${running.baseUrl}/api/events`, { headers: running.headers });
    expect(first.status).toBe(200);
    const reader = first.body!.getReader();
    await reader.read();

    const second = await fetch(`${running.baseUrl}/api/events`, { headers: running.headers });
    expect(second.status).toBe(429);
    await expect(second.json()).resolves.toMatchObject({ error: { code: 'EVENT_STREAM_LIMIT', retryable: true } });
    await reader.cancel();
  });

  it('uses SSE as a compact invalidation signal instead of copying provider output', () => {
    const frame = createDevEventStreamFrame({
      type: 'run.output',
      scope: { kind: 'TASK', taskId: 'task-1' },
      taskId: 'task-1',
      runId: 'run-1',
      payload: { source: 'agent', text: 'x'.repeat(1024 * 1024) },
      at: '2026-07-10T00:00:00.000Z'
    });
    expect(Buffer.byteLength(frame)).toBeLessThan(512);
    expect(frame).toContain('"type":"run.output"');
    expect(frame).toContain('"payload":null');
    expect(frame).not.toContain('xxx');
  });

  it('preserves the preview generation identity in compact invalidation frames', () => {
    const frame = createDevEventStreamFrame({
      type: 'preview.updated',
      scope: { kind: 'TASK', taskId: 'task-1' },
      taskId: 'task-1',
      previewGenerationId: 'generation-1',
      payload: null,
      at: '2026-07-10T00:00:00.000Z'
    });
    expect(Buffer.byteLength(frame)).toBeLessThan(512);
    expect(frame).toContain('"previewGenerationId":"generation-1"');
  });
});

function call(running: RunningServer, op: string, input?: unknown, init: { headers?: Record<string, string> } = {}): Promise<Response> {
  return fetch(`${running.baseUrl}/api/ops/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(init.headers ?? running.headers) },
    body: JSON.stringify(input === undefined ? {} : { input })
  });
}

async function startServer(
  overrides: Record<string, unknown> = {},
  options: Partial<Pick<DevHttpServerOptions, 'maxJsonBodyBytes' | 'maxEventStreamClients' | 'logger' | 'chooseRepositoryFolder'>> & { token?: string; ready?: boolean } = {}
): Promise<RunningServer> {
  const events = new AppEventBus();
  const service = {
    getAppSettings: vi.fn(async () => ({ theme: 'device' })),
    ...overrides
  } as unknown as TaskManagerService;
  const dispatcher = new HostDispatcher(service);
  if (options.ready !== false) dispatcher.ready();
  const security: DevApiSecurityConfig = { token: options.token ?? 'private-test-token', expectedHost: '', expectedOrigin: devRendererOrigin(5173) };
  const devServer = createDevHttpServer({
    host: { dispatcher, events },
    security,
    chooseRepositoryFolder: options.chooseRepositoryFolder ?? (async () => undefined),
    ...(options.maxJsonBodyBytes ? { maxJsonBodyBytes: options.maxJsonBodyBytes } : {}),
    ...(options.maxEventStreamClients ? { maxEventStreamClients: options.maxEventStreamClients } : {}),
    ...(options.logger ? { logger: options.logger } : {})
  });
  await new Promise<void>((resolve, reject) => {
    devServer.server.once('error', reject);
    devServer.server.listen(0, '127.0.0.1', resolve);
  });
  const address = devServer.server.address() as AddressInfo;
  security.expectedHost = `127.0.0.1:${address.port}`;
  const running: RunningServer = {
    devServer,
    baseUrl: `http://${security.expectedHost}`,
    headers: { [DEV_API_TOKEN_HEADER]: security.token || 'not-ready', origin: security.expectedOrigin, 'sec-fetch-site': 'same-origin' },
    events,
    dispatcher
  };
  runningServers.push(running);
  return running;
}

async function stopServer(running: RunningServer): Promise<void> {
  running.devServer.closeEventStreams();
  running.devServer.dispose();
  if (!running.devServer.server.listening) return;
  await new Promise<void>((resolve, reject) => {
    running.devServer.server.close((error) => (error ? reject(error) : resolve()));
    running.devServer.server.closeIdleConnections();
  });
}
