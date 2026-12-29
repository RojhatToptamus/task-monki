import { describe, expect, it, vi } from 'vitest';
import { AppEventBus } from '../core/runner/AppEventBus';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import { HostError } from '../shared/host/errors';
import { BOTS_OPERATIONS, HOST_OPERATIONS, isRunnerOnly, OPERATION_NAMES, PREVIEW_SECRETS_METHODS, SHARED_TASK_OPERATIONS, SHELL_OPERATIONS, type OperationName } from '../shared/host/operations';
import type { TaskDetailPage } from '../shared/taskDetailPage';
import { makeAgentItemRecord, makeRunRecord } from '../testSupport/rendererRecords';
import { HostDispatcher } from './dispatcher';

const taskId = '6b4e5fb8-9fac-4d80-9ec7-cf7c8b9daeb4';

/** A service that answers every method with its own name, and records each call. */
function recordingService() {
  const calls: Array<{ method: string; input: unknown }> = [];
  const answer = (method: string) => vi.fn(async (input?: unknown) => {
    calls.push({ method, input });
    return method;
  });
  const secrets = new Proxy({}, { get: (_target, method: string) => answer(`previewSecrets.${method}`) });
  const own: Record<string, unknown> = { previewSecrets: secrets, events: new AppEventBus() };
  const service = new Proxy({}, {
    get: (_target, method: string) => own[method] ?? answer(method)
  }) as unknown as TaskManagerService;
  return { service, calls };
}

/** An input each operation's parser accepts: none, an id, an object, or a server's system. */
function acceptedInput(op: OperationName): unknown {
  if (op === 'stageTaskAttachmentBatch') {
    return { attachments: [{ clientToken: 'client-token-0001', displayName: 'a.txt', bytes: new Uint8Array([104]).buffer }] };
  }
  for (const candidate of [undefined, 'id-1', {}, 'linux-x64']) {
    try {
      HOST_OPERATIONS[op].parse(candidate);
      return candidate;
    } catch {
      // The next shape.
    }
  }
  throw new Error(`No input parses for ${op}.`);
}

function ready(service: TaskManagerService): HostDispatcher {
  const dispatcher = new HostDispatcher(service);
  dispatcher.ready();
  return dispatcher;
}

/** A task's detail with these records and no others. */
function taskDetail(records: object) {
  const none: never[] = [];
  return {
    task: { id: taskId, currentIterationId: 'iteration-1' }, runs: none, chats: none, chatMessages: none, chatDrafts: {}, agentSessions: [{ id: 'session-1' }], agentItems: none,
    agentPlanRevisions: none, agentUsageSnapshots: none, agentSettingsObservations: none, agentSubagentObservations: none,
    interactionRequests: none, artifacts: none, gitSnapshots: none, events: none, textExcerpts: none, iterations: none, worktrees: none,
    githubRepositories: none, branchPublications: none, pullRequests: none, ciRollups: none, reviewRollups: none, mergeSnapshots: none,
    agentServers: none, previewGenerations: none, attachments: none, ...records
  };
}

describe('HostDispatcher', () => {
  it('serves every operation in the catalogue from the service method it names, and main\'s own only to main', async () => {
    const { service, calls } = recordingService();
    const dispatcher = ready(service);
    for (const op of OPERATION_NAMES) {
      if (Object.hasOwn(SHELL_OPERATIONS, op)) {
        await expect(dispatcher.call(op, acceptedInput(op), 'renderer')).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });
        continue;
      }
      // These are a runner's operations; what only a hub composes, no one here may send.
      if (Object.hasOwn(SHARED_TASK_OPERATIONS, op)) {
        const refused = HOST_OPERATIONS[op].remote!.hubComposed ? 'NOT_AUTHORIZED' : 'NOT_FOUND';
        await expect(dispatcher.call(op, acceptedInput(op), 'renderer'), op).rejects.toMatchObject({ code: refused });
        continue;
      }
      if (isRunnerOnly(op)) {
        await expect(dispatcher.call(op, acceptedInput(op), 'renderer'), op).rejects.toMatchObject({ code: 'NOT_FOUND' });
        continue;
      }
      if (Object.hasOwn(BOTS_OPERATIONS, op)) continue;
      // The owner's task detail is paged here.
      if (op === 'getTaskDetail') continue;
      calls.length = 0;
      await dispatcher.call(op, acceptedInput(op), 'renderer');
      const method = Object.hasOwn(PREVIEW_SECRETS_METHODS, op) ? `previewSecrets.${PREVIEW_SECRETS_METHODS[op as keyof typeof PREVIEW_SECRETS_METHODS]}` : op;
      expect(calls.map((call) => call.method), op).toEqual([method]);
    }
    await expect(dispatcher.call('releaseDesignCanvasRoute', 'canvas-unknown', 'shell')).resolves.toBeUndefined();
    await expect(dispatcher.call('getAppSettings', undefined, 'shell')).resolves.toBe('getAppSettings');
  });

  it('serves the bots of a host from what holds them, and none where the host has none', async () => {
    const { service } = recordingService();
    const bots = Object.fromEntries(Object.keys(BOTS_OPERATIONS).map((op) => [op, vi.fn(async () => op)]));
    const dispatcher = new HostDispatcher(service, undefined, bots);
    dispatcher.ready();
    await expect(dispatcher.call('getBot', { botId: 'bot-1' }, 'renderer')).resolves.toBe('getBot');
    expect(bots.getBot).toHaveBeenCalledWith({ botId: 'bot-1' });

    const without = ready(service);
    await expect(without.call('listBots', undefined, 'renderer')).resolves.toBeUndefined();
    await expect(without.call('getBot', { botId: 'bot-1' }, 'renderer')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('takes a right for a bot only from the page of this computer, and refuses what is no such request', async () => {
    const giveBotPermission = vi.fn(async () => undefined);
    const dispatcher = new HostDispatcher(recordingService().service, undefined, { giveBotPermission });
    dispatcher.ready();
    const asked = { id: 'permission-1', acts: ['PUSH'], repositoryIds: ['project-1'], endsAt: '2026-12-29T07:00:00.000Z' };
    await expect(dispatcher.call('giveBotPermission', asked, 'remote')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const wrong of [{ acts: ['RELEASE'] }, { endsAt: 'tomorrow' }, { endsAt: undefined }, { state: 'GIVEN' }]) {
      await expect(dispatcher.call('giveBotPermission', { ...asked, ...wrong }, 'renderer'), JSON.stringify(wrong)).rejects.toMatchObject({ code: 'INVALID' });
    }
    await expect(dispatcher.call('updateBot', { botId: 'bot-1', always: ['MERGE'] }, 'renderer')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(dispatcher.call('updateBot', { botId: 'bot-1', access: 'FULL' }, 'renderer')).rejects.toMatchObject({ code: 'INVALID' });
    expect(giveBotPermission).not.toHaveBeenCalled();
    await dispatcher.call('giveBotPermission', asked, 'renderer');
    expect(giveBotPermission).toHaveBeenCalledWith(asked);
  });

  it('refuses a window on another computer what needs the screen of this one, and serves it the rest', async () => {
    const { service, calls } = recordingService();
    const dispatcher = ready(service);
    const open = (action: string) => dispatcher.call('executeOpenTargetAction', { target: { type: 'repository', repositoryId: 'r' }, action }, 'remote');
    for (const action of ['open', 'reveal', 'openTerminal']) await expect(open(action), action).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(dispatcher.call('createDesign', {}, 'remote')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(calls).toEqual([]);

    await open('copyPath');
    await open('copyFileContents');
    await dispatcher.call('getBoardSnapshot', undefined, 'remote');
    expect(calls.map((call) => call.method)).toEqual(['executeOpenTargetAction', 'executeOpenTargetAction', 'getBoardSnapshot']);
    await expect(dispatcher.call('releaseDesignCanvasRoute', 'canvas-1', 'remote')).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });
  });

  it('refuses the calls it holds when the host stops before it recovered', async () => {
    const { service, calls } = recordingService();
    const dispatcher = new HostDispatcher(service);
    dispatcher.open();
    const held = dispatcher.call('createTask', { title: 't', prompt: 'p', repositoryId: 'r' }, 'renderer');
    await dispatcher.stop();
    await expect(held).rejects.toMatchObject({ code: 'HOST_STOPPING' });
    expect(calls).toEqual([]);
  });

  it('checks size, then the input, then who calls, before the service sees anything', async () => {
    const { service, calls } = recordingService();
    const dispatcher = ready(service);
    const refusal = (op: string, input: unknown, session: 'renderer' | 'shell' = 'renderer') =>
      dispatcher.call(op, input, session).then(() => 'answered', (error: HostError) => error.code);

    expect(await refusal('getBoardSnapshot.constructor', undefined)).toBe('NOT_FOUND');
    expect(await refusal('constructor', undefined)).toBe('NOT_FOUND');
    expect(await refusal('createTask', { title: 't', prompt: 'x'.repeat(3 * 1024 * 1024), repositoryId: 'r' })).toBe('INVALID');
    expect(await refusal('getTaskDetail', 't')).toBe('INVALID');
    expect(await refusal('createTask', { title: 't', prompt: 'p', repositoryId: 'r', createdBy: { kind: 'PERSON' } })).toBe('INVALID');
    expect(await refusal('sendChatMessage', { taskId: 't', id: 'm', text: 'go', actor: { kind: 'PERSON' } })).toBe('INVALID');
    // The input is checked before who calls: a renderer's malformed shell call is invalid, a well-formed one refused.
    expect(await refusal('releaseDesignCanvasRoute', 42)).toBe('INVALID');
    expect(await refusal('releaseDesignCanvasRoute', 'canvas-1')).toBe('NOT_AUTHORIZED');
    expect(calls).toEqual([]);
  });

  it('takes what a request holds as data: a discussion\'s author, an agent\'s form, a long message', async () => {
    const { service, calls } = recordingService();
    const dispatcher = ready(service);
    const discussion = { kind: 'DISCUSSION', id: 'd-1', author: 'reviewer', body: 'Rename this.' };
    await dispatcher.call('sendChatMessage', { taskId: 't', id: 'm', text: 'x'.repeat(65_536), reviewRequest: { items: [discussion] } }, 'renderer');
    await dispatcher.call('respondToInteraction', { interactionId: 'i', response: { content: { author: 'Ada', actor: 'agent' } } }, 'renderer');
    await dispatcher.call('saveDesignDraft', { designId: 'd', text: 'y'.repeat(1024 * 1024) }, 'renderer');
    expect(calls.map((call) => call.method)).toEqual(['sendChatMessage', 'respondToInteraction', 'saveDesignDraft']);
  });

  it('pages the owner\'s task detail as a hub reader\'s: the newest runs first, and earlier ones before a run', async () => {
    const runs = Array.from({ length: 14 }, (_, index) => String(index).padStart(2, '0')).map((number) => ({ id: `000000${number}-0000-4000-8000-000000000000`, sessionId: 'session-1', startedAt: `2026-10-30T00:00:${number}.000Z` }));
    const snapshot = taskDetail({ runs });
    const service = { events: new AppEventBus(), getTaskDetail: vi.fn(async () => snapshot) } as unknown as TaskManagerService;
    const dispatcher = ready(service);
    const latest = await dispatcher.call('getTaskDetail', { taskId }, 'renderer') as { kind: string; paging: { includedRuns: number; olderBeforeRunId: string | null } };
    expect(latest).toMatchObject({ kind: 'FULL', paging: { totalRuns: 14, includedRuns: 12, olderBeforeRunId: runs[2]!.id } });
    const earlier = await dispatcher.call('getTaskDetail', { taskId, beforeRunId: runs[2]!.id }, 'renderer');
    expect(earlier).toMatchObject({ kind: 'FULL', paging: { includedRuns: 2, olderBeforeRunId: null } });
  });

  it('gives what a running turn wrote so far with the task, once', async () => {
    const events = new AppEventBus();
    const run = makeRunRecord({ id: 'run-1', taskId, status: 'RUNNING' });
    const snapshot = taskDetail({ runs: [run], agentItems: [makeAgentItemRecord({ runId: run.id, providerItemId: 'msg-1', type: 'AGENT_MESSAGE', status: 'IN_PROGRESS', payload: { text: 'First.' } })] });
    const dispatcher = ready({ events, getTaskDetail: async () => {
      // A word that comes while the records are read reaches the client as an event.
      events.liveOutput.add(run, { kind: 'MESSAGE', itemId: 'msg-2', text: ' is' });
      return snapshot;
    } } as unknown as TaskManagerService);
    events.liveOutput.add(run, { kind: 'MESSAGE', itemId: 'msg-1', text: 'First.' });
    events.liveOutput.add(run, { kind: 'MESSAGE', itemId: 'msg-2', text: 'It' });

    const { liveOutput } = await dispatcher.call('getTaskDetail', { taskId }, 'renderer') as TaskDetailPage;
    // The first message stands in its record already.
    expect(liveOutput).toMatchObject([{ type: 'run.output', runId: 'run-1', payload: { itemId: 'msg-2', text: 'It', from: 0 } }]);
  });
});
