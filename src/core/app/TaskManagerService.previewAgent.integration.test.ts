import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApplicationPreviewSnapshot } from '../../shared/applicationPreview';
import type { ClientToolBridge } from '../agent/clientTools/ClientToolBridge';
import { git } from '../git/gitCli';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { TaskMonkiScenarioRegistry, type TaskMonkiScenario } from '../../testSupport/taskMonkiScenario';
import { sendTurn, settledMessage, sideChatFilesLookedAt } from '../../testSupport/chatTurn';

const scenarioRegistry = new TaskMonkiScenarioRegistry();

afterEach(async () => {
  await scenarioRegistry.dispose();
});

const PROPOSAL_YAML = `name: application
type: environment
primary: web
services:
  web:
    type: command
    cwd: .
    command: [node, server.mjs]
    ports: { http: PORT }
    ready: { type: tcp, port: http }
`;

async function previewScenario(name: string) {
  const scenario = await scenarioRegistry.create({ name, previewEnabled: true });
  await scenario.commitFile('package.json', JSON.stringify({ scripts: { dev: 'node server.mjs' } }));
  await scenario.commitFile('server.mjs', 'import http from "node:http"; http.createServer().listen(Number(process.env.PORT));\n');
  const task = await scenario.createTask({ title: 'Preview agent conversation' });
  const worktree = await prepareTestWorktree(scenario.service, task.id);
  return { scenario, task, worktree };
}

function bridgeOf(scenario: TaskMonkiScenario): ClientToolBridge {
  return (scenario.service as unknown as { clientToolBridge: ClientToolBridge }).clientToolBridge;
}

/** The preview of a task once it is as asked: read now, and each time the host says that it changed. A real process takes as long as it takes. */
function previewWhen(scenario: TaskMonkiScenario, taskId: string, is: (preview: ApplicationPreviewSnapshot) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const read = () => scenario.service.getApplicationPreview({ taskId }).then((preview) => { if (is(preview)) { stop(); resolve(); } }, (error: unknown) => { stop(); reject(error); });
    const stop = scenario.events.on((event) => { if (event.type === 'preview.updated' && 'taskId' in event.scope && event.scope.taskId === taskId) void read(); });
    void read();
  });
}

/** The one Preview chat of a task: sends words to it, and answers their started run. */
function previewChat(scenario: TaskMonkiScenario, taskId: string) {
  const chatId = randomUUID();
  const about = { taskId, chatId, side: 'PREVIEW' as const };
  // A Design has no task page, so its chat is read from the store.
  const host = {
    sendChatMessage: scenario.service.sendChatMessage.bind(scenario.service),
    getTaskDetail: scenario.store.getTaskDetail.bind(scenario.store)
  };
  return {
    chatId,
    turn: (text: string) => sendTurn(host, { ...about, text }),
    send: (text: string) => scenario.service.sendChatMessage({ ...about, id: randomUUID(), text }),
    record: async () => (await scenario.store.getTaskDetail(taskId)).chats.find((chat) => chat.id === chatId)!,
    folder: async (sessionId: string) => (await scenario.taskRuntime.getAgentSession(sessionId))!.worktreePath
  };
}

describe('TaskManagerService Preview agent', () => {
  it('gives the recovery agent the failing service output through the real runtime log API', async () => {
    const { scenario, task, worktree } = await previewScenario('preview-agent-failure-logs');
    await fs.writeFile(path.join(worktree.worktreePath, 'preview.yaml'), JSON.stringify({
      name: 'application', type: 'environment', primary: 'web', services: {
        web: { type: 'command', cwd: '.', command: [process.execPath, '-e', "console.error('Missing local setup for web'); process.exit(4)"] }
      }
    }));
    const started = await scenario.service.startApplicationPreview({ taskId: task.id });
    const attemptId = started.status!.candidate!.id;
    await previewWhen(scenario, task.id, (preview) => preview.approval?.attemptId === attemptId);
    await scenario.service.approveApplicationPreview({ taskId: task.id, attemptId });
    await previewWhen(scenario, task.id, (preview) => preview.status?.latest?.state === 'failed');
    const run = await previewChat(scenario, task.id).turn('Investigate the web failure.');
    expect(scenario.agent.startedTurns.at(-1)!.prompt).toContain('last run failed');
    const logs = await bridgeOf(scenario).invoke({
      tool: 'inspect_preview', runId: run.id, callId: randomUUID(), arguments: { what: 'logs', source: 'web', lines: 20 }
    });
    expect(logs.text).toContain('Missing local setup for web');
    expect(logs.text).toContain('(failed,');
  }, 30_000);

  it('tells the agent its run logs expired with the runtime instead of failing the tool call', async () => {
    const { scenario, task, worktree } = await previewScenario('preview-agent-expired-logs');
    await fs.writeFile(path.join(worktree.worktreePath, 'preview.yaml'), JSON.stringify({
      name: 'application', type: 'environment', primary: 'web', services: {
        web: { type: 'command', cwd: '.', command: [process.execPath, '-e', "console.error('output before restart'); process.exit(4)"] }
      }
    }));
    const started = await scenario.service.startApplicationPreview({ taskId: task.id });
    const attemptId = started.status!.candidate!.id;
    await previewWhen(scenario, task.id, (preview) => preview.approval?.attemptId === attemptId);
    await scenario.service.approveApplicationPreview({ taskId: task.id, attemptId });
    await previewWhen(scenario, task.id, (preview) => preview.status?.latest?.state === 'failed');
    // A runtime restart keeps the run's record and configuration but not its output.
    const applications = (scenario.service as unknown as { applications: { close(): Promise<void>; init(): Promise<void> } }).applications;
    await applications.close();
    await applications.init();
    const run = await previewChat(scenario, task.id).turn('Why did it fail?');
    const logs = await bridgeOf(scenario).invoke({ tool: 'inspect_preview', runId: run.id, callId: randomUUID(), arguments: { what: 'logs', lines: 20 } });
    expect(logs.text).toContain('expired when the Preview runtime restarted');
    const status = await bridgeOf(scenario).invoke({ tool: 'inspect_preview', runId: run.id, callId: randomUUID(), arguments: { what: 'status' } });
    expect(status.text).toContain(attemptId);
  }, 30_000);

  it('starts the turn when provider activity lands on the run while its repository baseline is taken', async () => {
    const { scenario, task } = await previewScenario('preview-agent-concurrent-activity');
    // A resumed provider session (Codex) records activity for the queued run while Task Monki
    // inspects the repository; the baseline must not be rejected as a stale update.
    const store = scenario.runtimeStore;
    const getSession = store.getSession.bind(store);
    let landed = false;
    store.getSession = async (id: string) => {
      const session = await getSession(id);
      if (!landed && session?.role === 'PREVIEW') {
        // Only once the turn's submission is claimed, which is when the orchestrator takes its baseline.
        const starting = (await store.listRunsByOwner(session.owner)).find((candidate) => candidate.sessionId === id && candidate.status === 'STARTING');
        if (starting) {
          landed = true;
          await store.updateRun(starting.id, starting.recordRevision, { lastEventAt: new Date().toISOString() }, `provider-activity:${starting.id}`);
        }
      }
      return session;
    };
    const run = await previewChat(scenario, task.id).turn('Check the setup.');
    expect(landed).toBe(true);
    expect((await store.getRun(run.id))!.repositoryIntegrity).toMatchObject({ status: 'PENDING', beforeFingerprint: expect.any(String) });
    expect(scenario.agent.startedTurns.at(-1)).toMatchObject({ mode: 'PREVIEW' });
  });

  it('names each registered checkout by the portable path preview.yaml uses, not one from the temporary worktree', async () => {
    const { scenario, task } = await previewScenario('preview-agent-checkout-paths');
    const backend = path.join(path.dirname(scenario.repositoryPath), 'sibling-backend');
    await fs.mkdir(backend);
    await git(backend, ['init', '-b', 'main']);
    await git(backend, ['-c', 'user.email=task-monki@example.invalid', '-c', 'user.name=Task Monki', 'commit', '--allow-empty', '-m', 'Initial commit']);
    await scenario.service.addRepository(backend);
    const run = await previewChat(scenario, task.id).turn('Which backends can I use?');
    const status = JSON.parse((await bridgeOf(scenario).invoke({ tool: 'inspect_preview', runId: run.id, callId: randomUUID(), arguments: { what: 'status' } })).text);
    expect(status.repositories).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'sibling-backend', configurationPath: '../sibling-backend' }),
      expect.objectContaining({ name: path.basename(scenario.repositoryPath), configurationPath: '.' })
    ]));
  });

  it('runs a detached PREVIEW conversation whose messages, questions and proposals never move the task workflow', async () => {
    const { scenario, task, worktree } = await previewScenario('preview-agent-conversation');
    const before = (await scenario.store.getTask(task.id))!;
    const proposalEvents: unknown[] = [];
    const unsubscribe = scenario.events.on((event) => {
      if (event.type === 'preview.recipe-generation.updated') proposalEvents.push(event.payload);
    });

    const chat = previewChat(scenario, task.id);
    const run = await chat.turn('Draft a preview configuration.');
    const started = scenario.agent.startedTurns.at(-1)!;
    expect(started.mode).toBe('PREVIEW');
    expect(started.prompt.startsWith('Draft a preview configuration.\n\n')).toBe(true);
    expect(started.prompt).toContain('[From Task Monki: preview state: no configuration file; never run]');
    // It only reads, and may ask for a folder outside its copy.
    expect(started.settings).toMatchObject({ sandbox: 'READ_ONLY', networkAccess: false, approvalPolicy: 'on-request' });

    const detail = await scenario.store.getTaskDetail(task.id);
    expect(run).toMatchObject({ mode: 'PREVIEW', status: 'RUNNING', chatId: chat.chatId });
    const session = detail.agentSessions.find((candidate) => candidate.id === run.sessionId)!;
    expect(session.role).toBe('PREVIEW');
    expect(session.standingRules).toContain('propose_preview_configuration');
    expect(session.standingRules).toContain(session.worktreePath);
    const after = (await scenario.store.getTask(task.id))!;
    expect([after.workflowPhase, after.currentRunId, after.currentAgentSessionId]).toEqual([before.workflowPhase, before.currentRunId, before.currentAgentSessionId]);

    // The agent reads state and proposes through the app-owned tools of its run.
    const status = await bridgeOf(scenario).invoke({ tool: 'inspect_preview', runId: run.id, callId: randomUUID(), arguments: { what: 'status' } });
    expect(JSON.parse(status.text)).toMatchObject({
      configurationFile: null,
      runs: [],
      repositories: [expect.objectContaining({ path: await fs.realpath(scenario.repositoryPath), status: 'AVAILABLE' })]
    });
    const rejected = await bridgeOf(scenario).invoke({
      tool: 'propose_preview_configuration', runId: run.id, callId: randomUUID(),
      arguments: { yaml: 'name: application\ntype: static\n', summary: 'Serves the site.' }
    });
    expect(rejected.text).toMatch(/^Rejected\./);
    expect(rejected.text).toContain('INVALID_RECIPE');
    const accepted = await bridgeOf(scenario).invoke({
      tool: 'propose_preview_configuration', runId: run.id, callId: randomUUID(),
      arguments: { yaml: PROPOSAL_YAML, summary: 'Runs the Node server.', notes: ['Readiness checks the listener.'] }
    });
    expect(accepted.text).toMatch(/^Accepted\./);
    const generation = await scenario.service.getPreviewRecipeGeneration({ taskId: task.id });
    expect(generation).toMatchObject({ status: 'READY', draft: { yaml: PROPOSAL_YAML, report: { summary: 'Runs the Node server.', notes: ['Readiness checks the listener.'] } } });
    expect(proposalEvents.at(-1)).toMatchObject({ status: 'READY' });
    await expect(fs.access(path.join(worktree.worktreePath, 'preview.yaml'))).rejects.toThrow();

    // A primary run cannot call the Preview tools.
    await expect(bridgeOf(scenario).invoke({ tool: 'inspect_preview', runId: randomUUID(), callId: randomUUID(), arguments: { what: 'status' } }))
      .rejects.toThrow('only to the Preview agent');

    // A message sent meanwhile waits for the answer, then goes on in the same session with the state as it is then.
    const next = await chat.send('Explain the readiness check.');
    expect(await scenario.service.readChatWaits({ taskId: task.id, chatId: chat.chatId })).toEqual({ [next.id]: { kind: 'AFTER_TURN' } });
    await scenario.completeRun(run.id, 'Proposed preview.yaml.');
    const explained = (await settledMessage(scenario.service, task.id, next.id)).runId!;
    expect((await scenario.store.getRun(explained))?.sessionId).toBe(run.sessionId);
    expect(scenario.agent.startedTurns.at(-1)!.prompt).toContain('awaits the person\'s review');
    await scenario.completeRun(explained, 'It checks the listener.');
    const saved = await scenario.service.acceptPreviewRecipeDraft({ taskId: task.id, draftId: generation.draft!.id, yaml: generation.draft!.yaml });
    expect(saved).toEqual({ recipePath: 'preview.yaml' });
    expect(await fs.readFile(path.join(worktree.worktreePath, 'preview.yaml'), 'utf8')).toBe(PROPOSAL_YAML);
    // The review of the task has the file at once, and not only after something else reads the files.
    expect(await scenario.store.getLatestGitSnapshot(task.id)).toMatchObject({ workingDiffFileCount: 1 });
    expect(proposalEvents.at(-1)).toMatchObject({ status: 'EMPTY' });
    expect((await scenario.service.getApplicationPreview({ taskId: task.id })).status?.active).toBeUndefined();
    unsubscribe();
  });

  it('refuses a default model for the Preview agent that its runtime would silently replace', async () => {
    const { scenario } = await previewScenario('preview-agent-models');
    await expect(scenario.service.updateAppSettings({ previewRecipeGenerationRuntimeId: scenario.agent.descriptor.id, previewRecipeGenerationModel: 'other-model' }))
      .rejects.toThrow('did not resolve the selected Preview model');
  });

  it('accepts a Preview conversation on another runtime than the task and keeps the task readable', async () => {
    const { scenario, task, worktree } = await previewScenario('preview-agent-other-runtime');
    const iteration = (await scenario.store.getCurrentIteration(task.id))!;
    const session = await scenario.createSession({ task, iteration, worktree, runtimeId: 'opencode', role: 'PREVIEW' });
    expect(session).toMatchObject({ role: 'PREVIEW', runtimeId: 'opencode' });
    const detail = await scenario.store.getTaskDetail(task.id);
    expect(detail.agentSessions.find((candidate) => candidate.id === session.id)).toMatchObject({ role: 'PREVIEW' });
    expect(detail.task.runtimeId).toBe('codex');
    expect(detail.task.currentAgentSessionId).toBeUndefined();
    await expect(scenario.service.getBoardSnapshot()).resolves.toBeTruthy();
  });

  it('keeps a message for an agent that is off, and sends it once the agent is on again', async () => {
    const { scenario, task } = await previewScenario('preview-agent-disabled-runtime');
    const internals = scenario.service as unknown as { appSettings: Record<string, unknown> };
    internals.appSettings = { ...internals.appSettings, disabledRuntimeIds: [scenario.agent.descriptor.id] };
    const chat = previewChat(scenario, task.id);
    const sent = await chat.send('Hello');
    expect(await settledMessage(scenario.service, task.id, sent.id)).toMatchObject({ text: 'Hello', state: 'NOT_SENT', detail: expect.stringContaining('is off') });
    expect(scenario.agent.startedTurns).toHaveLength(0);
    internals.appSettings = { ...internals.appSettings, disabledRuntimeIds: [] };
    await scenario.service.resendChatMessage({ taskId: task.id, id: sent.id });
    expect((await settledMessage(scenario.service, task.id, sent.id)).state).toBe('READ');
  });

  it('refuses the Preview agent in browser development with the reason instead of an approval policy the person cannot change', async () => {
    const scenario = await scenarioRegistry.create({ name: 'preview-agent-browser-boundary', previewEnabled: true, allowAgentNetworkAccess: false });
    const task = await scenario.createTask({ title: 'Preview agent in browser development' });
    await prepareTestWorktree(scenario.service, task.id);
    const sent = await previewChat(scenario, task.id).send('Hello');
    expect(await settledMessage(scenario.service, task.id, sent.id)).toMatchObject({
      state: 'NOT_SENT', detail: expect.stringMatching(/asks before reading folders.*Use the Electron app for the Preview agent/su)
    });
    expect(scenario.agent.startedTurns).toHaveLength(0);
  });

  it('proposes beside the task\'s agent and its edits, but never after its own copy of the files changed', async () => {
    const { scenario, task, worktree } = await previewScenario('preview-agent-changed-files');
    await sendTurn(scenario.service, { taskId: task.id });
    const chat = previewChat(scenario, task.id);
    const run = await chat.turn('Inspect only.');
    const propose = () => bridgeOf(scenario).invoke({
      tool: 'propose_preview_configuration', runId: run.id, callId: randomUUID(), arguments: { yaml: PROPOSAL_YAML, summary: 'Runs the server.' }
    });
    await fs.writeFile(path.join(worktree.worktreePath, 'server.mjs'), '// the task\'s agent works on it\n');
    expect((await propose()).text).toMatch(/^Accepted\./);

    const waiting = await chat.send('Then propose.');
    const copied = path.join(await chat.folder(run.sessionId), 'server.mjs');
    await fs.chmod(copied, 0o600);
    await fs.writeFile(copied, '// unexpected change\n');
    await expect(propose()).rejects.toThrow(/changed while/i);
    await scenario.completeRun(run.id);
    // What it proposed goes with its turn, and what waits is held with the reason.
    expect(await settledMessage(scenario.service, task.id, waiting.id)).toMatchObject({ state: 'WAITING', held: true });
    expect((await chat.record()).pause).toMatchObject({ cause: 'FAILED', detail: expect.stringContaining('Files changed while the agent was only allowed to read.') });
    expect((await scenario.store.getRun(run.id))?.status).toBe('FAILED');
    expect((await scenario.service.getPreviewRecipeGeneration({ taskId: task.id })).status).toBe('EMPTY');
    expect(await fs.readFile(path.join(worktree.worktreePath, 'server.mjs'), 'utf8')).toBe('// the task\'s agent works on it\n');
  });

  it('keeps its proposal, and the reason, where a later turn could not start', async () => {
    const { scenario, task } = await previewScenario('preview-agent-start-failed');
    const chat = previewChat(scenario, task.id);
    const run = await chat.turn('Draft a preview configuration.');
    await bridgeOf(scenario).invoke({ tool: 'propose_preview_configuration', runId: run.id, callId: randomUUID(), arguments: { yaml: PROPOSAL_YAML, summary: 'Runs the server.' } });
    const firstLookedAt = sideChatFilesLookedAt(scenario.service, chat.chatId);
    await scenario.completeRun(run.id, 'Proposed preview.yaml.');
    expect(await firstLookedAt).toBeUndefined();

    // The next session does not open, so no agent has the words and nothing was read.
    await scenario.service.updateChat({ taskId: task.id, chatId: chat.chatId, fresh: true });
    const createSession = scenario.agent.createSession.bind(scenario.agent);
    scenario.agent.createSession = async () => { throw new Error('The agent could not open a session.'); };
    const looked = sideChatFilesLookedAt(scenario.service, chat.chatId);
    const sent = await chat.send('Explain the readiness check.');
    expect(await settledMessage(scenario.service, task.id, sent.id)).toMatchObject({ state: 'NOT_SENT', detail: 'The agent could not open a session.' });
    const failed = (await scenario.store.getTaskDetail(task.id)).runs.find((candidate) => candidate.id !== run.id)!;
    expect(await looked).toBeUndefined();
    expect(await scenario.store.getRun(failed.id)).toMatchObject({ status: 'FAILED', terminalReason: 'The agent could not open a session.' });
    scenario.agent.createSession = createSession;

    const generation = await scenario.service.getPreviewRecipeGeneration({ taskId: task.id });
    expect(generation.status).toBe('READY');
    expect(await scenario.service.acceptPreviewRecipeDraft({ taskId: task.id, draftId: generation.draft!.id, yaml: PROPOSAL_YAML })).toEqual({ recipePath: 'preview.yaml' });
  });

  it('lets a repository Design without preview.yaml draft and save one through its detached Preview conversation', async () => {
    const scenario = await scenarioRegistry.create({ name: 'preview-agent-design-setup', designMode: true, previewEnabled: true });
    await scenario.commitFile('package.json', JSON.stringify({ scripts: { dev: 'node server.mjs' } }));
    await scenario.commitFile('server.mjs', 'import http from "node:http"; http.createServer().listen(Number(process.env.PORT));\n');
    const base = (await scenario.service.inspectDesignRepository({ repositoryId: scenario.repositoryId })).bases[0]!;
    let detail = await scenario.service.createDesign({ brief: 'Improve the home page.', creationToken: 'preview-agent-design-setup', runtimeId: 'codex',
      source: { kind: 'EXISTING_REPOSITORY', repositoryId: scenario.repositoryId, baseRef: base.refName, expectedBaseSha: base.sha } });
    const designId = detail.task.id;
    const workspace = detail.currentWorktree!.worktreePath;
    expect(detail.repositorySetup?.blocker).toBe('Save a preview.yaml configuration before starting Design.');
    const before = detail.task;

    const chat = previewChat(scenario, designId);
    const run = await chat.turn('Draft a preview configuration.');
    detail = await scenario.service.getDesign(designId);
    // The conversation is the Design's own, beside its work: no phase, run or session binding, and no Design turn.
    expect([detail.task.workflowPhase, detail.task.currentRunId, detail.task.currentAgentSessionId])
      .toEqual([before.workflowPhase, before.currentRunId, before.currentAgentSessionId]);
    expect(detail.turns).toHaveLength(1);
    expect([detail.turns[0]?.runId, detail.turns[0]?.outcome]).toEqual([undefined, undefined]);
    expect(detail.previewAgent?.runs.map((candidate) => [candidate.id, candidate.mode])).toEqual([[run.id, 'PREVIEW']]);
    // A message that waits can be removed, as in a task.
    const waiting = await chat.send('Then explain it.');
    const texts = async () => (await scenario.service.getDesign(designId)).previewAgent?.messages.map((item) => item.text);
    expect(await texts()).toEqual(['Draft a preview configuration.', 'Then explain it.']);
    await scenario.service.editChatMessage({ taskId: designId, id: waiting.id });
    expect(await texts()).toEqual(['Draft a preview configuration.']);

    // The agent's question belongs to the Preview conversation, never to the Design conversation.
    const server = await scenario.runtimeStore.createAgentServer({ runtimeId: run.runtimeId, runtimeKind: 'APP_SERVER', transport: 'STDIO', executable: 'scenario', argv: [] });
    await scenario.transitionRun(run.id, { status: 'RUNNING', serverInstanceId: server.id });
    const question = await scenario.taskRuntime.createInteractionRequest({
      runtimeId: run.runtimeId, serverInstanceId: server.id, providerRequestId: 1,
      taskId: designId, iterationId: run.iterationId, runId: run.id, sessionId: run.sessionId,
      type: 'USER_INPUT', request: { questions: [{ id: 'backend', header: 'Backend', question: 'Use a local backend?', isOther: true, isSecret: false }] },
      allowedActions: ['ANSWER'], policyWarnings: [], requestRawMessage: await scenario.runtimeStore.appendProtocolMessage(server.id, 'INBOUND', '{"id":1}')
    }, 'design-preview-question');
    detail = await scenario.service.getDesign(designId);
    expect(detail.chat.interactions).toEqual([]);
    expect(detail.previewAgent?.interactions.map((item) => item.id)).toEqual([question.id]);
    await scenario.taskRuntime.transitionInteractionRequest(question.id, 'PENDING', {
      status: 'STALE', respondedAt: new Date().toISOString(),
      decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { backend: ['No backend.'] } }
    }, 'design-preview-answer');
    await scenario.transitionRun(run.id, { status: 'RUNNING' });

    const proposed = await bridgeOf(scenario).invoke({
      tool: 'propose_preview_configuration', runId: run.id, callId: randomUUID(),
      arguments: { yaml: PROPOSAL_YAML, summary: 'Runs the Node server.' }
    });
    expect(proposed.text).toMatch(/^Accepted\./);
    await scenario.completeRun(run.id, 'Proposed preview.yaml.');
    const generation = await scenario.service.getPreviewRecipeGeneration({ taskId: designId });
    expect(generation.status).toBe('READY');
    await expect(fs.access(path.join(workspace, 'preview.yaml'))).rejects.toThrow();

    // Saving writes the file into the Design workspace without approving or starting the application.
    await expect(scenario.service.acceptPreviewRecipeDraft({ taskId: designId, draftId: generation.draft!.id, yaml: generation.draft!.yaml }))
      .resolves.toEqual({ recipePath: 'preview.yaml' });
    expect(await fs.readFile(path.join(workspace, 'preview.yaml'), 'utf8')).toBe(PROPOSAL_YAML);
    const application = await scenario.service.getApplicationPreview({ taskId: designId });
    expect([application.status?.active, application.status?.candidate, application.approval]).toEqual([undefined, undefined, undefined]);
    // The queued Design turn now proceeds to the next setup step instead of waiting for a file.
    detail = await scenario.service.getDesign(designId);
    expect(detail.repositorySetup).toMatchObject({ blocker: 'Select the application to design.' });
    expect(detail.repositorySetup?.workspaceChanged).toBeFalsy();
    expect(detail.task.workflowPhase).toBe(before.workflowPhase);

    // The Design's Preview conversation is durable state the next launch accepts.
    const profileRoot = scenario.persistence.paths.profileRoot;
    await scenario.service.shutdown();
    await scenario.persistence.close();
    const reopened = await openTestPersistence(profileRoot);
    try {
      expect((await reopened.tasks.getDesignDetail(designId)).previewAgent?.messages.map((item) => [item.text, item.state])).toEqual([['Draft a preview configuration.', 'READ']]);
    } finally {
      await reopened.close();
    }
  }, 30_000);

});
