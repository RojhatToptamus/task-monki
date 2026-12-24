import { createHash } from 'node:crypto';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings, AgentModel, AgentRuntimeState, Board, CreateBoardRequest, RunRecord, Task, TaskDetailSnapshot } from '../../shared/contracts';
import { DEFAULT_PERSON_APPEARANCE, type PersonAppearance, type PersonPreferences } from '../../shared/personPreferences';
import type { HubCallAnswer, HubCallBody } from '../../shared/host/clientLink';
import { carriesCommandId, HOST_OPERATIONS, type RemoteOperationName } from '../../shared/host/operations';
import type { TaskDetailPage, TaskDetailRead } from '../../shared/taskDetailPage';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { HostRequestError } from '../api/hostTransports';
import { HubRequestError, type HubSignal, type KeptCommand, type TeamMember, type TeamRequest, type TeamRequestList, type TeamRunner, type TeamTask } from '../api/hubClient';
import { makeAgentItemRecord, makeGitSnapshotRecord, makeRunRecord, makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import type { SignedInDevice, TeamRepositories, TeamView } from '../../shared/teamAdmin';
import { createWebPlatform } from '../api/platform/web';
import { renderApp } from '../../testSupport/hostTestKit';
import { RUNNER_CLAUDE, RUNNER_CODEX, testRunnerIdentity } from '../test/runnerIdentity';
import type { ConnectionSummary } from '../../shared/connections';

/**
 * The hub the browser app reads, as a member signed in to it would: its own resources, and its
 * runners' operations, which the app calls through each runner's client.
 */
const fake = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('../api/hubClient', async (actual) => ({ ...(await actual<object>()), createHubClient: () => fake.client }));

/** The app as a hub serves it to the browser: the web platform `main.tsx` builds there, on the hub above. */
const renderWeb = () => renderApp(createWebPlatform(window));

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // Each test is a fresh browser: nothing kept, at the app's own address, and the page as index.html starts it.
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  document.documentElement.dataset.mode = 'dark';
});

const dana = { personId: 'usr_dana', displayName: 'Dana Reyes' };
const sam = { personId: 'usr_sam', displayName: 'Sam' };
const task: TeamTask = {
  taskId: 'task-1', kind: 'TASK', organizationId: 'org_acme', title: 'Log the checkout totals', workflowPhase: 'IN_PROGRESS', createdBy: dana, driver: dana,
  leaseVersion: 1, receivedSequence: 3, requests: { waiting: 0, toCheck: 0 }, attention: null, deletion: null, preview: { state: 'STOPPED' },
  host: { hostId: 'host_1', name: 'linux-runner', state: 'ONLINE', lastSeenAt: null }
};
const member = (canDrive: boolean): TeamMember => ({
  user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' },
  memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role: 'member', canDrive, repositoryRead: canDrive }],
  invitations: []
});
/** What a teammate without repository read gets of a task from its runner: its title and phase. */
const safe = (shown: TeamTask): TaskDetailRead => ({ kind: 'SAFE', taskId: shown.taskId, title: shown.title, workflowPhase: 'IN_PROGRESS' });
/** A runner that is offline, as the hub refuses a call for it. */
const offline = () => new HostRequestError('The runner holding this task is offline.', 'HOST_OFFLINE', true, 503);

function hub() {
  let listener: (signal: HubSignal) => void = () => undefined;
  const events = {
    watch: vi.fn(), unwatch: vi.fn(), close: vi.fn(),
    takeWheel: vi.fn(async (taskId: string, expectedLeaseVersion: number) => ({ taskId, leaseVersion: expectedLeaseVersion + 1, holderPersonId: 'usr_sam' }))
  };
  /** The runner's read of a task, as `getTaskDetail` answers it. */
  const read = vi.fn(async (_input: { taskId: string; beforeRunId?: string }): Promise<TaskDetailRead> => safe(task));
  /** The runner's answer to a command: applied, unless a test says otherwise. */
  const command = vi.fn(async (_op: RemoteOperationName, _input: unknown, commandId: string): Promise<HubCallAnswer> => ({
    outcome: { commandId, taskId: task.taskId, status: 'APPLIED' }
  }));
  /** The runner's answer to any other read, such as a driver's Preview tab reading its proposal: none it serves here. */
  const query = vi.fn(async (_op: RemoteOperationName, _input: unknown): Promise<HubCallAnswer> => {
    throw new HostRequestError('The runner serves no such read here.', 'NOT_FOUND', false, 404);
  });
  /** What the person keeps at the hub; `keep` is a change another client of theirs makes. */
  let preferences: PersonPreferences = { appearance: DEFAULT_PERSON_APPEARANCE, views: [], revision: 0 };
  const keep = (change: (current: PersonPreferences) => Partial<Omit<PersonPreferences, 'revision'>>) => {
    preferences = { ...preferences, ...change(preferences), revision: preferences.revision + 1 };
    return preferences;
  };
  const client = {
    me: vi.fn(async (): Promise<TeamMember> => member(false)),
    preferences: vi.fn(async () => preferences),
    changeAppearance: vi.fn(async (change: Partial<PersonAppearance>) => keep((current) => ({ appearance: { ...current.appearance, ...change } }))),
    createView: vi.fn(async (input: CreateBoardRequest) => {
      const view: Board = { id: `view-${preferences.revision + 1}`, ...input, createdAt: TEST_NOW, updatedAt: TEST_NOW };
      return { ...keep((current) => ({ views: [view, ...current.views] })), view };
    }),
    tasks: vi.fn(async () => [task]),
    call: vi.fn(async (_hostId: string, op: RemoteOperationName, body: HubCallBody): Promise<HubCallAnswer> =>
      (op === 'getTaskDetail' ? { value: await read(body.input as { taskId: string }) }
        : carriesCommandId(HOST_OPERATIONS[op]) ? command(op, body.input, body.commandId!) : query(op, body.input))),
    requests: vi.fn(async (): Promise<TeamRequestList> => ({ requests: [], others: 0, driving: false })),
    kept: vi.fn(async (_taskId: string): Promise<KeptCommand[]> => []),
    writeRequest: vi.fn(async (_taskId: string, request: { id: string; text: string }) => ({ id: request.id }) as TeamRequest),
    runners: vi.fn(async (): Promise<TeamRunner[]> => []),
    // The team's GitHub installation covers one repository Sam reaches.
    teamRepositories: vi.fn(async (_organizationId: string): Promise<TeamRepositories> => ({
      repositories: [{ id: 'github:4242', owner: 'acme', name: 'web-app', canPush: true, setup: false }]
    })),
    team: vi.fn(async (organizationId: string): Promise<TeamView> => ({
      organizationId, organizationName: 'Acme team', role: 'member', members: [], invitations: [], runners: [], registrationTokens: [], gitHosts: []
    })),
    devices: vi.fn(async (): Promise<SignedInDevice[]> => []),
    connect: vi.fn((next: (signal: HubSignal) => void) => {
      listener = next;
      return events;
    })
  };
  fake.client = client;
  return { client, events, read, command, query, keep, signal: (signal: HubSignal) => listener(signal) };
}

/**
 * Sam drives a task before its first turn, read whole from its runner; or with the turns given, or
 * someone else driving. The hub lists its runner to Sam, who may create on it, as the runner last
 * said it lets drivers approve their previews: the driver's page offers preview steps.
 */
function driven(
  host: TeamTask['host']['state'] = 'ONLINE', agents?: AgentRuntimeState[], agentSettings: AgentExecutionSettings = { runtimeId: 'codex', model: 'gpt-large' },
  turns: { task?: Partial<Task>; runs: RunRecord[]; detail?: Partial<TaskDetailSnapshot> } = { runs: [] }, driver = sam, entry: Partial<TeamTask> = {}
) {
  const shown: TeamTask = { ...task, driver, host: { ...task.host, state: host }, ...entry };
  const detail = {
    // As a runner's own settings name its model: never a choice the driver made.
    task: makeTaskRecord({
      id: shown.taskId, title: shown.title, prompt: 'Log each checkout total once.', workflowPhase: 'BACKLOG',
      agentSettings, ...turns.task
    }),
    runs: turns.runs, agentItems: [], agentSessions: [], agentPlanRevisions: [], interactionRequests: [], taskInstructions: [], attachments: [],
    agentUsageSnapshots: [], agentSettingsObservations: [], agentSubagentObservations: [],
    artifacts: [], gitSnapshots: [], events: [], textExcerpts: [], iterations: [], worktrees: [], githubRepositories: [],
    branchPublications: [], pullRequests: [], ciRollups: [], reviewRollups: [], mergeSnapshots: [], agentServers: [], previewGenerations: [],
    ...turns.detail
  } as unknown as TaskDetailSnapshot;
  const paging = { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 512 };
  const fixture = hub();
  fixture.client.me.mockResolvedValue(member(true));
  fixture.client.tasks.mockResolvedValue([shown]);
  fixture.client.runners.mockResolvedValue([{ hostId: shown.host.hostId, organizationId: shown.organizationId, name: shown.host.name, mayCreate: true, state: host,
    lastSeenAt: null, previewApproval: 'DRIVER' }]);
  fixture.read.mockResolvedValue({ kind: 'FULL', detail, paging, ...(agents ? { agents } : {}) });
  return fixture;
}

it('lists the team\'s tasks on the app\'s own board, opens one in its task page, and sends a request under one id until the hub has it', async () => {
  const { client, signal } = hub();
  client.writeRequest.mockRejectedValueOnce(new HubRequestError('The hub cannot be reached.', 0));
  renderWeb();
  // The frame is the desktop's: its rail, its board, its title bar.
  expect(screen.getByRole('navigation', { name: 'Primary' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  // Without repository read, the page holds the task's place in its team and its requests.
  expect(await screen.findByRole('heading', { name: 'Log the checkout totals' })).toBeTruthy();
  expect(screen.getByText('Driven by Dana Reyes')).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Agent' })).toBeNull();
  await waitFor(() => expect(client.requests).toHaveBeenCalledOnce());

  fireEvent.change(screen.getByRole('textbox', { name: 'Request' }), { target: { value: 'Show the coupon code in the receipt.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect((await screen.findByRole('alert')).textContent).toBe('The hub cannot be reached.');
  // Left and opened again, the page sends the same request, still unanswered, under the same id.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect((await screen.findByRole('textbox', { name: 'Request' }) as HTMLTextAreaElement).value).toBe('Show the coupon code in the receipt.');
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(client.writeRequest).toHaveBeenCalledTimes(2));
  const [first, second] = client.writeRequest.mock.calls.map((call) => call[1]);
  expect(second).toEqual({ id: first!.id, text: 'Show the coupon code in the receipt.' });
  const reads = client.requests.mock.calls.length;
  act(() => signal({ kind: 'requests', taskId: task.taskId }));
  await waitFor(() => expect(client.requests.mock.calls.length).toBe(reads + 1));

  // Back is the title bar's.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(await screen.findByRole('button', { name: 'Open Log the checkout totals' })).toBeTruthy();
});

// Catches a board that says the team has no tasks before the hub has listed them.
it('stands the board as its skeleton until the team\'s tasks are read, then lists them', async () => {
  const { client } = hub();
  let list!: (tasks: TeamTask[]) => void;
  client.tasks.mockReturnValue(new Promise((resolve) => { list = resolve; }));
  renderWeb();
  await waitFor(() => expect(screen.queryAllByRole('status').map((status) => status.textContent)).toContain('Loading'));
  expect(screen.queryByText('No tasks')).toBeNull();
  await act(async () => list([task]));
  expect(await screen.findByRole('button', { name: 'Open Log the checkout totals' })).toBeTruthy();
  expect(screen.queryAllByRole('status').map((status) => status.textContent)).not.toContain('Loading');
});

it('names the open task and the view in the page\'s address, so a reload keeps it, a link opens it, and Back returns', async () => {
  hub();
  const first = renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByRole('heading', { name: 'Log the checkout totals' })).toBeTruthy();
  expect(window.location.search).toBe(`?task=${task.taskId}`);
  // Loaded again at that address, as a reload or a shared link loads it, the page opens the task.
  first.unmount();
  renderWeb();
  expect(await screen.findByRole('heading', { name: 'Log the checkout totals' })).toBeTruthy();
  // The browser's Back moves the page with the address.
  act(() => {
    window.history.replaceState(null, '', '/?view=inbox');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Log the checkout totals' })).toBeNull());
  expect(window.location.search).toBe('?view=inbox');
});

it('reads the open task again while a turn streams, and at once when it ends', async () => {
  const { read, signal } = driven();
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  await waitFor(() => expect(read).toHaveBeenCalledOnce());

  vi.useFakeTimers();
  for (let tick = 0; tick < 30; tick += 1) {
    await act(async () => {
      signal({ kind: 'task', taskId: task.taskId, eventType: 'run.activity' });
      vi.advanceTimersByTime(100);
    });
  }
  expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  const settled = read.mock.calls.length;
  await act(async () => {
    signal({ kind: 'task', taskId: task.taskId, eventType: 'run.terminal' });
    vi.advanceTimersByTime(60);
  });
  expect(read.mock.calls.length).toBe(settled + 1);
});

/** A runner task's turns given, its worktree prepared before its first turn. */
const prepared = (detail: Partial<TaskDetailSnapshot> = {}) => ({
  task: { currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1' }, runs: [],
  detail: { worktrees: [{
    id: 'worktree-1', taskId: task.taskId, repositoryId: 'repo-1', iterationId: 'iteration-1', ownership: 'MANAGED', worktreePath: '/srv/runner/work/task-1',
    branchName: 'task-monki/log-totals', baseRef: 'main', baseSha: 'a'.repeat(40), status: 'PRESENT', createdAt: TEST_NOW, updatedAt: TEST_NOW
  }], ...detail } as Partial<TaskDetailSnapshot>
});

// Catches a runner task whose first turn takes a step This computer's tasks never take, and a start that is
// sent, or kept, while the runner is away.
it('starts a runner task as This computer does, its worktree prepared first, each step held while the runner is offline', async () => {
  const unprepared = driven('OFFLINE');
  const first = renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  // The head names the runner after the branch, and says how it is away: never heard from.
  expect(await screen.findByText('Not connected yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
  expect(screen.getByText('Log each checkout total once.')).toBeTruthy();
  // No worktree yet: Start prepares one and starts the turn in one press, and waits for the runner.
  expect((screen.getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Prepare worktree' })).toBeNull();
  expect(unprepared.command).not.toHaveBeenCalled();
  first.unmount();

  // Prepared, the driver starts the turn on it; away again, the start keeps its place, held.
  const { command, client, signal } = driven('ONLINE', undefined, undefined, prepared());
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Start implementation' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith('startRun', { taskId: task.taskId }, expect.any(String)));
  client.tasks.mockResolvedValue([{ ...task, driver: sam, host: { ...task.host, state: 'OFFLINE' } }]);
  act(() => signal({ kind: 'directory' }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(true));
  expect(screen.getAllByText('linux-runner has not connected yet').length).toBeGreaterThan(0);
});

it('offers the driver every model and effort the runner\'s runtime offers, and starts on the one chosen', async () => {
  const model = (name: string, displayName: string): AgentModel => ({
    id: `codex:openai/${name}`, runtimeId: 'codex', modelProvider: 'openai', model: name, displayName, hidden: false,
    supportedReasoningEfforts: ['low', 'medium', 'high'], serviceTiers: [], inputModalities: ['text'], isDefault: false
  });
  // A runner that keeps no connections offers its runtime with its own catalog.
  const catalog: AgentRuntimeState = {
    preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Ready.'), capabilities: codexCapabilities() },
    models: [model('gpt-large', 'Large'), model('gpt-small', 'Small'), model('gpt-tiny', 'Tiny')],
    refreshedAt: '2026-10-29T10:00:00Z'
  };
  const { command } = driven('ONLINE', [catalog], { runtimeId: 'codex' }, prepared());
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Model: /u }));
  const listbox = screen.getByRole('listbox', { name: 'Models by provider' });
  expect(within(listbox).getAllByRole('option')).toHaveLength(3);
  fireEvent.click(within(listbox).getByRole('option', { name: /Small/u }));
  const efforts = within(screen.getByRole('group', { name: 'Model reasoning' }));
  fireEvent.click(efforts.getByRole('button', { name: /High/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith(
    'startRun', { taskId: task.taskId, choice: { model: 'gpt-small', reasoningEffort: 'high' } }, expect.any(String)
  ));
});

it('offers another agent of the runner on the driver\'s connected account, and starts the first turn on it with its runtime named', async () => {
  const CODEX_PLAN = '00000000-0000-4000-8000-0000000000c1';
  const runtime = (id: string, displayName: string): AgentRuntimeState => ({
    preflight: { runtime: { ...CODEX_RUNTIME_DESCRIPTOR, id, displayName }, readiness: createRuntimeReadiness('READY', 'Ready.'), capabilities: codexCapabilities() },
    models: [], refreshedAt: '2026-11-21T10:00:00Z'
  });
  // The runner's default runtime and Codex, with no models of the runner's own: each source's catalog lists them.
  const ready = prepared();
  const { command, query, client } = driven('ONLINE', [runtime('claude-agent-acp', 'Claude'), runtime('codex', 'Codex')], { runtimeId: 'claude-agent-acp' },
    { ...ready, task: { ...ready.task, runtimeId: 'claude-agent-acp' } });
  client.runners.mockResolvedValue([{ hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', mayCreate: true, state: 'ONLINE', lastSeenAt: null,
    previewApproval: 'DRIVER',
    connections: (await testRunnerIdentity('host_1')).facts }]);
  // Sam's own ChatGPT plan there, chosen for Codex and signed in, with its catalog.
  const plan: ConnectionSummary = { id: CODEX_PLAN, kind: 'chatgpt-plan', runtimeId: 'codex', place: { kind: 'RUNNER', hostId: 'host_1' }, state: 'connected', runningTurns: 0, forgettable: true };
  const gpt: AgentModel = {
    id: 'codex:openai/gpt-5', runtimeId: 'codex', modelProvider: 'openai', model: 'gpt-5', displayName: 'GPT-5', hidden: false,
    supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text'], isDefault: true
  };
  query.mockImplementation(async (op: RemoteOperationName): Promise<HubCallAnswer> => {
    if (op === 'listConnections') return { value: [plan] };
    if (op === 'getActiveConnections') return { value: { codex: CODEX_PLAN } };
    if (op === 'getConnectionCatalog') return { value: [{ connectionId: CODEX_PLAN, runtimeId: 'codex', models: [{ ...gpt, connectionId: CODEX_PLAN }], state: 'connected', startable: true }] };
    throw new HostRequestError('The runner serves no such read here.', 'NOT_FOUND', false, 404);
  });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Model: /u }));
  const listbox = screen.getByRole('listbox', { name: 'Models by provider' });
  fireEvent.click(within(listbox).getByRole('option', { name: /GPT-5/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith(
    'startRun', { taskId: task.taskId, choice: { model: 'gpt-5', reasoningEffort: 'low', runtimeId: 'codex' } }, expect.any(String)
  ));
});

it('offers a teammate the wheel and a request in the Now panel and the Agent tab\'s foot, never on the title row', async () => {
  // The driver set no name: the hub names her by her address, the page by the part before the @.
  driven('ONLINE', undefined, undefined, { runs: [] }, { personId: 'usr_dana', displayName: 'dana@example.invalid' });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  // The title row is a local task's: the title and the task's menu; the runner follows the branch.
  const title = await screen.findByRole('heading', { name: 'Log the checkout totals', level: 1 });
  expect(within(title.parentElement!).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Task options for Log the checkout totals']);
  expect(screen.getAllByLabelText('Runner').length).toBeGreaterThan(0);
  // The Now panel says who drives, then asking first and the wheel after it.
  const panel = within(await screen.findByRole('region', { name: 'Current step' }));
  expect(panel.getByText('Driven by dana')).toBeTruthy();
  const steps = panel.getAllByRole('button');
  expect(steps).toEqual([panel.getByRole('button', { name: 'Request a change' }), panel.getByRole('button', { name: 'Take the wheel' })]);
  // Asking opens the requests with the composer ready.
  fireEvent.click(steps[0]!);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Request' })));
  // Where a driver's composer stands, the Agent tab says who drives and holds the same steps.
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
  expect(await screen.findByText('dana drives')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Take the wheel' })).toBeTruthy();
  expect(screen.queryByText(/dana@example\.invalid/u)).toBeNull();
});

it('holds both steps while the wheel moves, then gives the driver\'s first step the focus', async () => {
  const { client, events } = driven('ONLINE', undefined, undefined, { runs: [] }, dana);
  let moved!: () => void;
  events.takeWheel.mockImplementationOnce(() => new Promise((resolve) => {
    moved = () => resolve({ taskId: task.taskId, leaseVersion: 2, holderPersonId: sam.personId });
  }));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const panel = within(await screen.findByRole('region', { name: 'Current step' }));
  fireEvent.click(panel.getByRole('button', { name: 'Take the wheel' }));
  // While it moves, the step holds its press and says so in its own cell, and asking waits with it.
  const taking = await panel.findByRole('button', { name: 'Taking…' }) as HTMLButtonElement;
  expect([taking.getAttribute('aria-busy'), (panel.getByRole('button', { name: 'Request a change' }) as HTMLButtonElement).disabled]).toEqual(['true', true]);
  // Taken: the page is the driver's, and its lead step has the focus once the requests read for it say so.
  client.tasks.mockResolvedValue([{ ...task, leaseVersion: 2, driver: sam }]);
  client.requests.mockResolvedValue({ requests: [], others: 0, driving: true });
  await act(async () => moved());
  await waitFor(() => expect(document.activeElement?.closest('[aria-label="Current step"]')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Take the wheel' })).toBeNull();
});

it('holds a teammate\'s wheel while the runner is away, saying what it waits for', async () => {
  driven('OFFLINE', undefined, undefined, { runs: [] }, dana);
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  // Read once the page has the task: the step waits, and says for which runner.
  await waitFor(() => {
    const take = screen.getByRole('button', { name: 'Take the wheel' }) as HTMLButtonElement;
    expect(take.disabled).toBe(true);
    expect(document.getElementById(take.getAttribute('aria-describedby')!)?.textContent).toBe('Waits for linux-runner');
  });
});

it('offers New task only to those who may create one, and takes the wheel at the lease the person saw', async () => {
  const { client, events, read, signal } = hub();
  const { unmount } = renderWeb();
  await screen.findByRole('button', { name: 'Open Log the checkout totals' });
  expect((screen.getByRole('button', { name: 'New task' }) as HTMLButtonElement).disabled).toBe(true);
  unmount();

  client.me.mockResolvedValue(member(true));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  events.takeWheel.mockRejectedValueOnce(new HubRequestError('Someone else changed this first.', 409));
  fireEvent.click((await screen.findAllByRole('button', { name: 'Take the wheel' }))[0]!);
  // Who took it is a fact in the Now panel, from the task as the hub has it now, not an alarm.
  expect(await screen.findByText('Dana Reyes took the wheel first')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(events.takeWheel).toHaveBeenLastCalledWith('task-1', 1);
  // The fact follows the wheel: once someone else drives, it says who drives now.
  client.tasks.mockResolvedValue([{ ...task, leaseVersion: 2, driver: { personId: 'usr_lee', displayName: 'Lee Chen' } }]);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText('Driven by Lee Chen')).toBeTruthy();
  expect(screen.queryByText(/took the wheel first$/u)).toBeNull();

  const theirs = { ...task, leaseVersion: 3, driver: sam };
  client.tasks.mockResolvedValue([theirs]);
  read.mockResolvedValue(safe(theirs));
  fireEvent.click(screen.getAllByRole('button', { name: 'Take the wheel' })[0]!);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Take the wheel' })).toBeNull());
  expect(screen.queryByText(/took the wheel first$/u)).toBeNull();
});

it('keeps the open task\'s page and says so in place when the task leaves the directory', async () => {
  const { client, events, read, signal } = hub();
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  await waitFor(() => expect(read).toHaveBeenCalledOnce());

  client.tasks.mockResolvedValue([]);
  act(() => signal({ kind: 'directory' }));
  expect((await screen.findByRole('alert')).textContent).toBe('This task is no longer shared with you.');
  const title = screen.getByRole('heading', { name: 'Log the checkout totals' });
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(screen.queryByRole('button', { name: 'Open app' })).toBeNull();
  expect(events.unwatch).toHaveBeenCalledWith(task.taskId);
});

it('creates a task on the team\'s runner from New task, on Runner alone, then opens it', async () => {
  const { client, command, read, signal: fixtureSignal } = hub();
  const created = (taskId: string): TeamTask => ({ ...task, taskId, title: 'Round the tax', workflowPhase: 'BACKLOG', driver: sam });
  client.me.mockResolvedValue(member(true));
  client.runners.mockResolvedValue([{ hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', mayCreate: true, state: 'ONLINE', lastSeenAt: null,
    previewApproval: 'NONE' }]);
  command.mockImplementation(async (_op, input, commandId) => {
    const { taskId } = input as { taskId: string };
    client.tasks.mockResolvedValue([task, created(taskId)]);
    read.mockImplementation(async ({ taskId: shown }) => safe(shown === taskId ? created(shown) : task));
    return { outcome: { commandId, taskId, status: 'APPLIED' } };
  });
  const { signal } = { signal: (next: HubSignal) => fixtureSignal(next) };
  renderWeb();
  await screen.findByRole('button', { name: 'Open Log the checkout totals' });
  // What the runners list is current once the hub's connection is open.
  act(() => signal({ kind: 'connected' } as HubSignal));
  await waitFor(() => expect((screen.getByRole('button', { name: 'New task' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'New task' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'New team task' }));
  expect(dialog.queryByRole('group', { name: 'Location' })).toBeNull();
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Repository: web-app, acme/web-app' })).toBeTruthy());
  fireEvent.change(dialog.getByRole('textbox', { name: 'Title' }), { target: { value: 'Round the tax' } });
  fireEvent.change(dialog.getByRole('textbox', { name: 'Description' }), { target: { value: 'Round the tax down to cents.' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Create task in web-app' }));

  expect(await screen.findByRole('heading', { name: 'Round the tax' })).toBeTruthy();
  expect(command).toHaveBeenCalledWith('createTask', {
    taskId: expect.any(String), title: 'Round the tax', prompt: 'Round the tax down to cents.', repositoryId: 'github:4242', repositoryName: 'acme/web-app'
  }, expect.any(String));
  expect(client.call.mock.calls.find((call) => call[1] === 'createTask')?.[0]).toBe('host_1');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens Settings at Account, with each team and Appearance after it, and signs out of the web session there', async () => {
  const forms: HTMLFormElement[] = [];
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) { forms.push(this); });
  const { client } = hub();
  client.me.mockResolvedValue(member(true));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  // Only what the browser can do: no device sign-in, no settings of this computer's.
  const sections = within(screen.getByRole('navigation', { name: 'Settings' }));
  await waitFor(() => expect(sections.getAllByRole('button').map((item) => item.textContent)).toEqual(['Account', 'Acme team', 'Repositories', 'Agents', 'Appearance']));
  expect(await screen.findByText(`sam@example.invalid on ${window.location.host}`)).toBeTruthy();
  expect(screen.getByRole('row', { name: /Acme team/u })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Hub' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(forms).toHaveLength(1);
  expect(new URL(forms[0]!.action).pathname).toBe('/sign-out');
});

it('lets an admin delete an archived task after confirming, and keep it while its deletion waits', async () => {
  const { client, read } = hub();
  const archived: TeamTask = { ...task, workflowPhase: 'ARCHIVED' };
  const deleting: TeamTask = { ...archived, deletion: { requestedAt: '2026-10-28T10:00:00.000Z', removesAt: '2026-11-27T10:00:00.000Z' } as TeamTask['deletion'] };
  client.me.mockResolvedValue({ ...member(false), memberships: [{ ...member(false).memberships[0]!, role: 'admin' }] });
  client.tasks.mockResolvedValue([archived]);
  read.mockResolvedValue(safe(archived));
  Object.assign(client, { requestDeletion: vi.fn(async () => deleting), keepTask: vi.fn(async () => archived) });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Task options for Log the checkout totals' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Delete task?' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Delete task' }));
  await waitFor(() => expect((client as unknown as { requestDeletion: ReturnType<typeof vi.fn> }).requestDeletion).toHaveBeenCalledWith('task-1'));
  expect(await screen.findByText(/^Deleting on /u)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Task options for Log the checkout totals' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Keep task' }));
  await waitFor(() => expect((client as unknown as { keepTask: ReturnType<typeof vi.fn> }).keepTask).toHaveBeenCalledWith('task-1'));
});

/**
 * Sam drives a runner task whose ready pull request may merge: the runner's full read, its
 * checks passing, its review approved, at `head`.
 */
function mergeable(host: TeamTask['host']['state'], head = 'f'.repeat(40)) {
  const run = makeRunRecord({ id: 'run-1', taskId: task.taskId, status: 'COMPLETED' });
  const fixture = driven(host, undefined, undefined, {
    task: {
      workflowPhase: 'IN_REVIEW', currentRunId: run.id, currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1',
      projection: { ...makeTaskRecord().projection, worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY',
        githubPullRequestNumber: 82, ciChecks: 'PASSING', reviews: 'APPROVED', merge: 'MERGEABLE' }
    },
    runs: [run]
  });
  const owner = { taskId: task.taskId, iterationId: 'iteration-1', worktreeId: 'worktree-1' };
  const read = fixture.read.getMockImplementation();
  fixture.read.mockImplementation(async (input) => {
    const shown = await read!(input) as Extract<TaskDetailRead, { kind: 'FULL' }>;
    return { ...shown, detail: { ...shown.detail,
      worktrees: [{ ...owner, id: 'worktree-1', repositoryId: 'repo-1', ownership: 'MANAGED', worktreePath: 'task-1', branchName: 'task/log-totals',
        baseRef: 'main', baseSha: 'a'.repeat(40), status: 'PRESENT', createdAt: TEST_NOW, updatedAt: TEST_NOW }],
      gitSnapshots: [makeGitSnapshotRecord({ ...owner, status: 'PUSHED', headSha: head, upstreamSha: head })],
      pullRequests: [{ ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
        isDraft: false, headRefOid: head, headRefName: 'task/log-totals', baseRefName: 'main', title: 'Log the totals', observedAt: TEST_NOW }],
      ciRollups: [{ ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'PASSING', requiredStatus: 'UNKNOWN', totalCount: 1,
        pendingCount: 0, passingCount: 1, failingCount: 0, skippedCount: 0, canceledCount: 0, checkDetails: [{ name: 'unit', status: 'passed' }], observedAt: TEST_NOW }],
      reviewRollups: [{ ...owner, id: 'review-rollup-1', pullRequestNumber: 82, headSha: head, status: 'APPROVED', observedAt: TEST_NOW }],
      mergeSnapshots: [{ ...owner, id: 'merge-1', pullRequestNumber: 82, headSha: head, status: 'MERGEABLE', mergedAt: null, observedAt: TEST_NOW }]
    } as TaskDetailSnapshot } as TaskDetailRead;
  });
  fixture.query.mockImplementation(async (op) => {
    if (op === 'readPullRequestMergeOptions') {
      return { value: { methods: ['MERGE', 'SQUASH'], defaultMethod: 'MERGE', deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task/log-totals', base: 'main' } };
    }
    throw new HostRequestError('The runner serves no such read here.', 'NOT_FOUND', false, 404);
  });
  return fixture;
}

it('lets a runner task\'s driver merge the head they read, through the dialog This computer shows, and says why the runner refused one', async () => {
  const head = 'f'.repeat(40);
  const { command } = mergeable('ONLINE', head);
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const slot = await screen.findByRole('region', { name: 'Current step' });
  expect(within(slot).getByRole('heading', { name: 'Ready to merge' })).toBeTruthy();
  fireEvent.click(within(slot).getByRole('button', { name: 'Merge' }));
  const dialog = await screen.findByRole('dialog', { name: 'Merge pull request' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Squash' }));
  command.mockImplementationOnce(async (_op, _input, commandId) => ({ outcome: { commandId, taskId: task.taskId, status: 'REJECTED', reason: 'CONFLICT' } }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Squash and merge' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith('mergePullRequest',
    { taskId: task.taskId, method: 'SQUASH', expectedHeadSha: head, deleteBranch: true }, expect.any(String)));
  // Refused, the dialog stays with the runner's reason, and nothing more is sent.
  expect(await within(dialog).findByText(/was not merged: it changed since you read it/u)).toBeTruthy();
  // Besides the merges, the page read the pull request once as the task opened.
  const merges = () => command.mock.calls.filter(([op]) => op === 'mergePullRequest');
  expect(merges()).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Squash and merge' }));
  await waitFor(() => expect(merges()).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Merge pull request' })).toBeNull());
});

it('keeps a runner task\'s delivery steps in their place while its runner is offline, held and saying why', async () => {
  const { command, query, read, signal } = mergeable('OFFLINE');
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const slot = await screen.findByRole('region', { name: 'Current step' });
  const merge = within(slot).getByRole('button', { name: 'Merge' }) as HTMLButtonElement;
  expect(merge.disabled).toBe(true);
  expect(within(slot).getAllByText('linux-runner has not connected yet').length).toBeGreaterThan(0);
  fireEvent.click(merge);
  expect(screen.queryByRole('dialog', { name: 'Merge pull request' })).toBeNull();

  // Before a pull request, the checkout's changes wait for Commit, held the same way.
  const merged = read.getMockImplementation()!;
  read.mockImplementation(async (input) => {
    const shown = await merged(input) as Extract<TaskDetailRead, { kind: 'FULL' }>;
    return { ...shown, detail: { ...shown.detail,
      task: { ...shown.detail.task, projection: { ...shown.detail.task.projection, git: 'DIRTY', githubPullRequest: 'NOT_CREATED', githubPullRequestNumber: undefined,
        ciChecks: 'UNKNOWN', reviews: 'UNKNOWN', merge: 'UNKNOWN' } },
      repository: { id: 'repo-1', kind: 'FOLDER', name: 'web-app', path: '/srv/web-app', status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW },
      gitSnapshots: [makeGitSnapshotRecord({ taskId: task.taskId, status: 'DIRTY', unstagedCount: 1, workingDiffFileCount: 1, dirtyFingerprint: 'dirty' })],
      pullRequests: [], ciRollups: [], reviewRollups: [], mergeSnapshots: []
    } as TaskDetailSnapshot } as TaskDetailRead;
  });
  act(() => signal({ kind: 'task', taskId: task.taskId }));
  const commit = await within(slot).findByRole('button', { name: 'Commit' }) as HTMLButtonElement;
  expect(commit.disabled).toBe(true);
  expect(document.getElementById(commit.getAttribute('aria-describedby')!)?.textContent).toBe('linux-runner has not connected yet');
  fireEvent.click(commit);
  expect(command).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalledWith('readPullRequestMergeOptions', expect.anything());
});

it('never says the driver\'s turn is under way, on its page or in the list, while its runner is away', async () => {
  const run = makeRunRecord({ taskId: task.taskId, status: 'RUNNING' });
  const { client, signal } = driven('ONLINE', undefined, undefined, {
    task: { workflowPhase: 'IN_PROGRESS', currentRunId: run.id, projection: { ...makeTaskRecord().projection, agentRun: 'RUNNING' } }, runs: [run]
  });
  const shown: TeamTask = { ...task, driver: sam };
  const lastSeen = new Date();
  lastSeen.setSeconds(0, 0);
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(lastSeen);
  const away = (offline: 'STOPPED' | 'UNREACHABLE' | 'REVOKED'): TeamTask => ({
    ...shown, host: { ...shown.host, state: 'OFFLINE', offline, lastSeenAt: lastSeen.toISOString(), ...(offline === 'REVOKED' ? { revokedAt: lastSeen.toISOString() } : {}) }
  });
  const lifecycle = () => screen.getByRole('list', { name: 'Lifecycle' }).textContent;
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  // Online, the turn is under way.
  expect(await screen.findByText(/is working$/u)).toBeTruthy();
  expect(lifecycle()).toContain('Running');

  // Its network is cut: what the page shows is as last read, and the runner may still be working.
  client.tasks.mockResolvedValue([away('UNREACHABLE')]);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText(`Last seen working at ${clock}`)).toBeTruthy();
  expect(screen.getByText('linux-runner may still be working; changes show when it reconnects. An approval it asks for waits.')).toBeTruthy();
  expect(screen.getAllByText(`Unreachable since ${clock}`).length).toBeGreaterThan(0);
  expect(screen.queryByText(/is working$/u)).toBeNull();
  expect(lifecycle()).not.toContain('Running');

  // Its service stops: the turn ended with it. Continue, which the hub keeps, sends when it is back;
  // Retry, which acts on the turn as the runner left it, waits for it.
  client.tasks.mockResolvedValue([away('STOPPED')]);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText(`linux-runner stopped at ${clock}`)).toBeTruthy();
  expect(screen.getByText('The turn was interrupted.')).toBeTruthy();
  expect(screen.getByText('Sends when linux-runner is back')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Continue work' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Retry implementation' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Waits for linux-runner')).toBeTruthy();
  expect(screen.queryByText(/is working$/u)).toBeNull();

  // An admin revokes it: it cannot come back, and nothing says it will.
  client.tasks.mockResolvedValue([away('REVOKED')]);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText(`linux-runner was revoked at ${clock}`)).toBeTruthy();
  expect(screen.getByText('It can no longer connect; the turn shows as it was last read.')).toBeTruthy();
  expect(screen.getAllByText(`Revoked at ${clock}`).length).toBeGreaterThan(0);
  expect(screen.queryByText(/reconnect|when the runner is back/u)).toBeNull();

  // The list names the runner after its glyph, with its state word, and no word of work.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await screen.findByRole('button', { name: 'Open Log the checkout totals' });
  const place = screen.getByText('linux-runner').closest('.tm-runner-tag')!;
  expect(within(place as HTMLElement).getByLabelText('Runner')).toBeTruthy();
  expect(within(place as HTMLElement).getByText(`Revoked at ${clock}`)).toBeTruthy();
  expect(screen.queryByText(/working/iu)).toBeNull();
});

it('says a turn still queued when its runner stopped had not started', async () => {
  const run = makeRunRecord({ taskId: task.taskId, status: 'QUEUED' });
  const { client, signal } = driven('ONLINE', undefined, undefined, {
    task: { workflowPhase: 'IN_PROGRESS', currentRunId: run.id, projection: { ...makeTaskRecord().projection, agentRun: 'QUEUED' } }, runs: [run]
  });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText('Queued')).toBeTruthy();
  client.tasks.mockResolvedValue([{ ...task, driver: sam, host: { ...task.host, state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: null } }]);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText('The turn had not started; it can be retried when linux-runner is back.')).toBeTruthy();
  expect(screen.queryByText(/interrupted/u)).toBeNull();
});

it('shows the requests the hub holds when the page is opened, or reloaded, while its runner is away', async () => {
  const { client, read } = driven('OFFLINE');
  const away: TeamTask = { ...task, driver: sam, host: { ...task.host, state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: null } };
  client.tasks.mockResolvedValue([away]);
  // Its runner cannot be read: the hub says so.
  read.mockRejectedValue(offline());
  const request: TeamRequest = {
    id: 'request-1', mine: false, status: 'OPEN', authorName: 'Dana Reyes', authorRemoved: false, text: 'Show the coupon code in the receipt.',
    context: null, reply: null, replyBy: null, mode: null, followsRequestId: null, judged: false, createdAt: Date.now(), updatedAt: Date.now()
  };
  client.requests.mockResolvedValue({ requests: [request], others: 0, driving: true });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText('Show the coupon code in the receipt.')).toBeTruthy();
  expect(screen.getByText(/^Stopped( at | on |$)/u)).toBeTruthy();
  // The driver passes it on once the page knows the turn; the line over the requests says why it waits.
  const send = screen.getByRole('button', { name: 'Send to agent' }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  expect(document.getElementById(send.getAttribute('aria-describedby')!)?.textContent).toBe('The rest of the task shows when the runner is back');
  expect((screen.getByRole('button', { name: 'Decline' }) as HTMLButtonElement).disabled).toBe(false);
});

/** A task after its first turn, so its driver has a message to write. */
const written = Date.parse('2026-10-29T14:02:00Z');
const afterFirstTurn = () => {
  const run = makeRunRecord({ taskId: task.taskId, status: 'COMPLETED' });
  return { task: { workflowPhase: 'IN_PROGRESS' as const, currentRunId: run.id }, runs: [run] };
};
const menuOf = async (name: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'ArrowDown' });
  return within(await screen.findByRole('menu', { name }));
};

it('shows the driver\'s message the hub keeps for the offline runner in the queue, and why once the hub says it never reached the agent', async () => {
  const { command, signal } = driven('OFFLINE', undefined, undefined, afterFirstTurn());
  command.mockImplementation(async (_op, _input, commandId) => ({ held: commandId }));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Round the tax down to cents.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  // Kept for the runner: shown after the queue's own, waiting for it.
  expect(await screen.findByText('Round the tax down to cents.')).toBeTruthy();
  expect(await screen.findByText('Sends when the runner is back.')).toBeTruthy();
  // The draft is the driver's on the runner; the message goes with its own words.
  const [op, input, commandId] = command.mock.calls.find((call) => call[0] !== 'saveTaskAgentDraft')!;
  expect(op).toBe('continueRun');
  expect(input).toEqual({ taskId: task.taskId, runId: expect.any(String), instruction: 'Round the tax down to cents.' });

  // The runner stayed away: the hub says so over the socket, and the message stays with why.
  act(() => signal({ kind: 'outcome', outcome: { commandId, taskId: task.taskId, status: 'REJECTED', reason: 'EXPIRED' } }));
  expect(await screen.findByText('The runner stayed offline, so this was never delivered.')).toBeTruthy();
  expect(screen.getByText('Round the tax down to cents.')).toBeTruthy();
});

it('shows a notice the task page raises in the browser\'s toast region, as the desktop does', async () => {
  const { command } = driven('ONLINE', undefined, undefined, afterFirstTurn());
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  await screen.findByRole('tab', { name: 'Agent' });
  fireEvent.click((await menuOf('Task options for Log the checkout totals')).getByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith('transitionTask', { taskId: task.taskId, toPhase: 'ARCHIVED' }, expect.any(String)));
  const notice = await screen.findByText('Task archived.');
  expect(notice.closest('.tm-notifier')).not.toBeNull();
});

it('holds Archive until the team\'s record says archived, then offers Reopen beside an admin\'s Delete…, which reopens it where it was', async () => {
  const { client, command, read } = driven('ONLINE', undefined, undefined, afterFirstTurn());
  client.me.mockResolvedValue({ ...member(true), memberships: [{ ...member(true).memberships[0]!, role: 'admin' }] });
  const before = await read({ taskId: task.taskId }) as TaskDetailPage;
  const from = before.detail.task.workflowPhase;
  // The runner tells the directory before it answers: the read after Archive finds it archived.
  command.mockImplementation(async (op, input, commandId) => {
    if (op === 'transitionTask' && (input as { toPhase: string }).toPhase === 'ARCHIVED') {
      client.tasks.mockResolvedValue([{ ...task, driver: sam, workflowPhase: 'ARCHIVED' }]);
      read.mockResolvedValue({ ...before, detail: { ...before.detail, task: { ...before.detail.task, workflowPhase: 'ARCHIVED' }, events: [{
        id: 'archived', type: 'TRANSITION_COMPLETED', taskId: task.taskId, source: 'ui', sourceEventId: 'archived', occurredAt: TEST_NOW, receivedAt: TEST_NOW,
        payload: { fromPhase: from, toPhase: 'ARCHIVED', reason: 'Guarded transition accepted.' }
      }] } });
    }
    return { outcome: { commandId, taskId: task.taskId, status: 'APPLIED' } };
  });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  await screen.findByRole('tab', { name: 'Agent' });
  const reads = client.tasks.mock.calls.length;
  fireEvent.click((await menuOf('Task options for Log the checkout totals')).getByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(client.tasks.mock.calls.length).toBeGreaterThan(reads));
  await waitFor(async () => {
    const items = (await menuOf('Task options for Log the checkout totals')).getAllByRole('menuitem');
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-disabled') === 'true'])).toEqual(
      expect.arrayContaining([['Reopen', false], ['Delete…', false]])
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  });
  // The runner reads where it was archived from: the page sends Reopen alone.
  fireEvent.click((await menuOf('Task options for Log the checkout totals')).getByRole('menuitem', { name: 'Reopen' }));
  await waitFor(() => expect(command).toHaveBeenLastCalledWith('reopenTask', { taskId: task.taskId }, expect.any(String)));
});

/** Sam's task with a turn under way on its runner, and its read once the runner has settled that turn as `settled`. */
async function runningThenSettled(settled: RunRecord['status']) {
  const run = makeRunRecord({ taskId: task.taskId, status: 'RUNNING' });
  const fixture = driven('ONLINE', undefined, undefined, {
    task: { workflowPhase: 'IN_PROGRESS', currentRunId: run.id, projection: { ...makeTaskRecord().projection, agentRun: 'RUNNING' } }, runs: [run]
  });
  const shown: TeamTask = { ...task, driver: sam };
  const page = await fixture.read({ taskId: task.taskId }) as TaskDetailPage;
  const detail: TaskDetailSnapshot = page.detail;
  const settledRead: TaskDetailPage = { ...page, detail: {
    ...detail, task: { ...detail.task, projection: { ...detail.task.projection, agentRun: settled } }, runs: [{ ...run, status: settled }]
  } };
  const away: TeamTask = { ...shown, host: { ...shown.host, state: 'OFFLINE', offline: 'UNREACHABLE', lastSeenAt: new Date().toISOString() } };
  return { ...fixture, shown, away, settledRead };
}

it('reads the open task again when its runner comes back, so the page says what the runner settled meanwhile', async () => {
  const { client, read, signal, shown, away, settledRead } = await runningThenSettled('INTERRUPTED');
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText(/is working$/u)).toBeTruthy();

  // The runner is killed: the directory says so, and reads are refused.
  const before = read.mock.calls.length;
  client.tasks.mockResolvedValue([away]);
  read.mockRejectedValue(offline());
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText(/^Last seen working/u)).toBeTruthy();
  // Its runner's move has the task read again, which the hub refuses for it.
  await waitFor(() => expect(read.mock.calls.length).toBe(before + 1));

  // It starts again and finds the turn interrupted as it starts: no event of that reaches the page,
  // only the directory's word that it is back.
  client.tasks.mockResolvedValue([shown]);
  read.mockResolvedValue(settledRead);
  const reads = read.mock.calls.length;
  act(() => signal({ kind: 'directory' }));
  await waitFor(() => expect(read.mock.calls.length).toBe(reads + 1));
  await waitFor(() => expect(screen.queryByText(/^Last seen working/u)).toBeNull());
  expect(screen.queryByText(/is working$/u)).toBeNull();
  expect(screen.queryByText(/linux-runner (unreachable|offline|stopped)/u)).toBeNull();
  expect(screen.getAllByText('Interrupted').length).toBeGreaterThan(0);
  expect(screen.getByRole('button', { name: 'Retry implementation' })).toBeTruthy();

  // Back for good, the page reads again only on news: another word from the directory reads nothing.
  act(() => signal({ kind: 'directory' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  expect(read.mock.calls.length).toBe(reads + 1);
});

it('says its runner stands where the list says, not where a refused read of the task says', async () => {
  const { client, read, signal, away } = await runningThenSettled('RUNNING');
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText(/is working$/u)).toBeTruthy();

  // A read refused in a runner's moment away, which the directory does not list it as: the page
  // keeps the list's word, and the directory's next word is its own.
  read.mockRejectedValue(offline());
  const reads = read.mock.calls.length;
  act(() => signal({ kind: 'task', taskId: task.taskId }));
  await waitFor(() => expect(read.mock.calls.length).toBe(reads + 1));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(screen.queryByText(/^Unreachable since/u)).toBeNull();
  expect(screen.getByText(/is working$/u)).toBeTruthy();

  client.tasks.mockResolvedValue([away]);
  act(() => signal({ kind: 'directory' }));
  expect((await screen.findAllByText(/^Unreachable since/u)).length).toBeGreaterThan(0);
});

it('reads a task opened while its runner was away once the runner is back', async () => {
  const { client, read, signal, shown, settledRead } = await runningThenSettled('INTERRUPTED');
  const away: TeamTask = { ...shown, host: { ...shown.host, state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: new Date().toISOString() } };
  client.tasks.mockResolvedValue([away]);
  read.mockRejectedValue(offline());
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText('The rest of the task shows when the runner is back')).toBeTruthy();

  client.tasks.mockResolvedValue([shown]);
  read.mockResolvedValue(settledRead);
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByRole('button', { name: 'Retry implementation' })).toBeTruthy();
  expect(screen.queryByText('The rest of the task shows when the runner is back')).toBeNull();
});

it('says a revoked runner\'s task cannot continue, and lets an admin archive and delete it at the hub', async () => {
  const { client, read } = hub();
  const revoked: TeamTask = { ...task, host: { ...task.host, state: 'OFFLINE', offline: 'REVOKED', lastSeenAt: new Date(written).toISOString(), revokedAt: new Date(written).toISOString() } };
  const archived: TeamTask = { ...revoked, workflowPhase: 'ARCHIVED' };
  client.me.mockResolvedValue({ ...member(false), memberships: [{ ...member(false).memberships[0]!, role: 'admin' }] });
  client.tasks.mockResolvedValue([revoked]);
  read.mockRejectedValue(offline());
  const archiveTask = vi.fn(async () => archived);
  const requestDeletion = vi.fn(async () => null);
  Object.assign(client, { archiveTask, requestDeletion });
  renderWeb();
  // The board marks it as the page does.
  expect(await screen.findByText('Runner removed')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByText('This task cannot continue')).toBeTruthy();
  expect(screen.queryByText('The rest of the task shows when the runner is back')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  await waitFor(() => expect(archiveTask).toHaveBeenCalledWith('task-1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Delete task?' }));
  expect(dialog.getByText('It is deleted from your team now. Its branch and pull request stay.')).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'Delete task' }));
  await waitFor(() => expect(requestDeletion).toHaveBeenCalledWith('task-1'));
});

/** A teammate's request as the hub lists it to the person, oldest first: waiting, unless a test says otherwise. */
const asked = (overrides: Partial<TeamRequest> = {}): TeamRequest => ({
  id: 'request-1', mine: false, status: 'OPEN', authorName: 'Dana Reyes', authorRemoved: false, text: 'Show the coupon code in the receipt.',
  context: null, reply: null, replyBy: null, mode: null, followsRequestId: null, judged: false, createdAt: written, updatedAt: written, ...overrides
});
/** The Now panel's quote of a request: its author in front of its words, read as one line. */
const quoted = (line: string) => (_: string, element: Element | null) => element?.tagName === 'P' && element.textContent === line;

it('opens a task on its Overview, whose Now panel holds the oldest request waiting on its driver, counted as the card counts them', async () => {
  const { client } = driven('ONLINE', undefined, undefined, afterFirstTurn(), sam, { requests: { waiting: 2, toCheck: 0 } });
  client.requests.mockResolvedValue({ requests: [
    asked(), asked({ id: 'request-2', authorName: 'lee@example.invalid', text: 'Round the tax too.', createdAt: written + 60_000 })
  ], others: 0, driving: true });
  const decide = { acceptRequest: vi.fn(async () => ({})), declineRequest: vi.fn(async () => ({})) };
  Object.assign(client, decide);
  renderWeb();
  // The card counts what waits on the driver, as the panel's title does.
  expect(await screen.findByText('2 requests waiting')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Log the checkout totals' }));
  const panel = within(await screen.findByRole('region', { name: 'Current step' }));
  expect(await panel.findByRole('heading', { name: '2 requests waiting' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  // The oldest, its author in front; declining comes before passing it on, the page's primary last.
  expect(panel.getByText(quoted('Dana Reyes Show the coupon code in the receipt.'))).toBeTruthy();
  const steps = () => panel.getAllByRole('button').map((button) => button.textContent);
  expect(steps()).toEqual(['Open requests', 'Decline', 'Send to agent']);
  // Finishing waits below with its facts, and its step quiet: the request is the page's one primary.
  const finishing = within(screen.getByRole('heading', { name: 'Finishing' }).closest('section')!);
  expect(finishing.getByText('Git not checked yet')).toBeTruthy();
  expect(finishing.getAllByRole('button').map((button) => button.textContent)).toEqual(['Move to review']);
  expect(document.querySelectorAll('.tm-overview .primary-button')).toHaveLength(1);
  // Declining asks for an optional reply first: the field, then Cancel and Decline, which sends it;
  // passing on waits meanwhile. Escape closes it and gives the focus back to Decline.
  fireEvent.click(panel.getByRole('button', { name: 'Decline' }));
  const reply = panel.getByRole('textbox', { name: 'Reply to Dana Reyes' });
  expect(document.activeElement).toBe(reply);
  expect(reply.getAttribute('placeholder')).toBe('Reply to Dana Reyes (optional)');
  expect(steps()).toEqual(['Open requests', 'Cancel', 'Decline']);
  fireEvent.keyDown(reply, { key: 'Escape' });
  expect(panel.queryByRole('textbox')).toBeNull();
  expect(document.activeElement).toBe(panel.getByRole('button', { name: 'Decline' }));
  // Passing it on sends the oldest to the agent as the next turn; the panel's title keeps the focus
  // while the hub answers, and the next request takes its place under it.
  client.requests.mockResolvedValue({ requests: [
    asked({ status: 'ACCEPTING' }), asked({ id: 'request-2', authorName: 'lee@example.invalid', text: 'Round the tax too.', createdAt: written + 60_000 })
  ], others: 0, driving: true });
  fireEvent.click(panel.getByRole('button', { name: 'Send to agent' }));
  expect(document.activeElement).toBe(panel.getByRole('heading', { name: '2 requests waiting' }));
  await waitFor(() => expect(decide.acceptRequest).toHaveBeenCalledWith('task-1', 'request-1', expect.objectContaining({ mode: 'CONTINUE' })));
  expect(await panel.findByRole('heading', { name: '1 request waiting' })).toBeTruthy();
  expect(document.activeElement).toBe(panel.getByRole('heading', { name: '1 request waiting' }));
  expect(panel.getByText(quoted('lee Round the tax too.'))).toBeTruthy();
  // The one passed on is still on its way: the next waits for it, so it never goes against the turn before.
  const next = panel.getByRole('button', { name: 'Send to agent' }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  expect(document.getElementById(next.getAttribute('aria-describedby')!)?.textContent).toBe('Waits for the last request to reach the agent');
  expect(decide.declineRequest).not.toHaveBeenCalled();
  // The rest are read on the Requests tab.
  fireEvent.click(panel.getByRole('button', { name: 'Open requests' }));
  expect(screen.getByRole('tab', { name: 'Requests' }).getAttribute('aria-selected')).toBe('true');
});

it('reads the requests again as the wheel moves, so the new driver decides them, their first step focused', async () => {
  const { client } = driven('ONLINE', undefined, undefined, afterFirstTurn(), dana);
  // While Dana drives, Sam reads only that a request from someone else waits.
  client.requests.mockResolvedValue({ requests: [], others: 1, driving: false });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const panel = within(await screen.findByRole('region', { name: 'Current step' }));
  // Sam takes it: the directory says he drives, and the hub now lists him the request to decide.
  client.tasks.mockResolvedValue([{ ...task, leaseVersion: 2, driver: sam, requests: { waiting: 1, toCheck: 0 } }]);
  client.requests.mockResolvedValue({ requests: [asked()], others: 0, driving: true });
  fireEvent.click(await panel.findByRole('button', { name: 'Take the wheel' }));
  // The panel is the driver's now, a new one: read it again.
  expect(await screen.findByRole('heading', { name: '1 request waiting' })).toBeTruthy();
  const driving = within(screen.getByRole('region', { name: 'Current step' }));
  // Declining comes first, so no request goes to the agent on a stray keystroke.
  await waitFor(() => expect(document.activeElement).toBe(driving.getByRole('button', { name: 'Decline' })));
});

it('offers a driver who lost the wheel no decision, though the requests last read still say they drive', async () => {
  const { client, signal } = driven('ONLINE', undefined, undefined, afterFirstTurn(), sam, { requests: { waiting: 1, toCheck: 0 } });
  client.requests.mockResolvedValue({ requests: [asked()], others: 0, driving: true });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByRole('heading', { name: '1 request waiting' })).toBeTruthy();
  // Lee takes the wheel; the requests are read again, but that read has not answered yet.
  client.tasks.mockResolvedValue([{ ...task, leaseVersion: 2, driver: { personId: 'usr_lee', displayName: 'Lee Chen' } }]);
  client.requests.mockReturnValue(new Promise<TeamRequestList>(() => undefined));
  act(() => signal({ kind: 'directory' }));
  expect(await screen.findByText('Driven by Lee Chen')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send to agent' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
  expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
});

it('gives a request\'s author their check in the Now panel before the wheel, and the diff of what changed', async () => {
  const { client } = driven('ONLINE', undefined, undefined, afterFirstTurn(), dana, { requests: { waiting: 0, toCheck: 1 } });
  client.requests.mockResolvedValue({ requests: [asked({ mine: true, authorName: 'Sam', status: 'READY_TO_CHECK' })], others: 0, driving: false });
  const judgeRequest = vi.fn(async () => ({}));
  Object.assign(client, { judgeRequest });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const panel = within(await screen.findByRole('region', { name: 'Current step' }));
  expect(await panel.findByRole('heading', { name: 'Ready to check' })).toBeTruthy();
  expect(panel.getByText(quoted('You Show the coupon code in the receipt.'))).toBeTruthy();
  expect(panel.getAllByRole('button').map((button) => button.textContent)).toEqual(['View diff', 'Still wrong', 'Confirm change']);
  fireEvent.click(panel.getByRole('button', { name: 'Confirm change' }));
  await waitFor(() => expect(judgeRequest).toHaveBeenCalledWith('task-1', 'request-1', expect.objectContaining({ verdict: 'CONFIRMED' })));
  fireEvent.click(panel.getByRole('button', { name: 'View diff' }));
  expect(screen.getByRole('tab', { name: 'Review' }).getAttribute('aria-selected')).toBe('true');
});

it('gives the title the focus as a task opens before its runner answers, and leaves the focus where the person moved it when the rest arrives', async () => {
  const { read } = driven('ONLINE', undefined, undefined, afterFirstTurn());
  const whole = await read({ taskId: task.taskId });
  let answer: (value: TaskDetailRead) => void = () => undefined;
  read.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const title = await screen.findByRole('heading', { name: 'Log the checkout totals' });
  await waitFor(() => expect(document.activeElement).toBe(title));

  const back = screen.getByRole('button', { name: 'Back' });
  back.focus();
  await act(async () => { answer(whole); });
  expect(await screen.findByRole('tab', { name: 'Agent' })).toBeTruthy();
  await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
  expect(document.activeElement).toBe(back);
});

it('reads the directory once more for a task a link names before giving up on it, so a task just created opens', async () => {
  const { client, read } = hub();
  const linked: TeamTask = { ...task, taskId: '7f3c2a1e-5b4d-4c6e-8f9a-0b1c2d3e4f5a', title: 'Round the tax' };
  client.tasks.mockResolvedValueOnce([task]).mockResolvedValue([task, linked]);
  read.mockImplementation(async ({ taskId }) => safe(taskId === linked.taskId ? linked : task));
  window.history.replaceState(null, '', `/app/?task=${linked.taskId}`);
  try {
    renderWeb();
    expect(await screen.findByRole('heading', { name: 'Round the tax' })).toBeTruthy();
    expect(client.tasks).toHaveBeenCalledTimes(2);
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('shows none of This computer\'s parts, and asks no local host for anything', async () => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return new Response('{}', { status: 404 });
  }));
  vi.stubGlobal('EventSource', class {
    constructor(url: string) { asked.push(url); }
    addEventListener() {}
    close() {}
  });
  const { client, signal } = hub();
  client.me.mockResolvedValue(member(true));
  client.runners.mockResolvedValue([{ hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', mayCreate: true, state: 'ONLINE', lastSeenAt: null,
    previewApproval: 'NONE',
    connections: { personalKeys: 'NO_AGENT_USER', hostPublicKey: 'MCowBQYDK2VwAyEA0000000000000000000000000000', agents: [RUNNER_CODEX, RUNNER_CLAUDE] } }]);
  renderWeb();
  await screen.findByRole('button', { name: 'Open Log the checkout totals' });
  act(() => signal({ kind: 'connected' } as HubSignal));

  // The rail has the lists, Designs, which the team's runner offers, and Settings: no page of This computer's own.
  // Discourse is there where the runner serves it (App.discourse.dom.test.tsx).
  const rail = within(screen.getByRole('navigation', { name: 'Primary' }));
  expect(rail.queryByRole('button', { name: 'Previews' })).toBeNull();
  expect(rail.getByRole('button', { name: 'Designs' })).toBeTruthy();
  // Settings has the person's account, their team, its repositories, Agents and the browser's own appearance: none of This computer's settings.
  fireEvent.click(rail.getByRole('button', { name: 'Settings' }));
  const nav = within(await screen.findByRole('navigation', { name: 'Settings' }));
  expect(nav.getAllByRole('button').map((section) => section.textContent)).toEqual(['Account', 'Acme team', 'Repositories', 'Agents', 'Appearance']);
  // Agents has the runner's agents alone, on the runner's account: each row opens, and offers no step there.
  fireEvent.click(nav.getByRole('button', { name: 'Agents' }));
  const connections = within(await screen.findByRole('region', { name: 'Agents' }));
  expect(connections.queryByRole('heading', { name: 'This computer' })).toBeNull();
  expect(connections.getAllByText('Team account')).toHaveLength(2);
  expect(connections.getAllByRole('button').map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
  // New task creates on a runner alone.
  await waitFor(() => expect((screen.getByRole('button', { name: 'New task' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'New task' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'New team task' }));
  expect(dialog.queryByRole('group', { name: 'Location' })).toBeNull();
  // Work starts from a description or the repository's GitHub work, never a checkout of This computer's.
  expect(within(dialog.getByRole('group', { name: 'Task source' })).getAllByRole('button').map((button) => button.textContent))
    .toEqual(['New work', 'Issue', 'Pull request']);
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));

  fireEvent.click(rail.getByRole('button', { name: 'Tasks' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByRole('heading', { name: 'Log the checkout totals' })).toBeTruthy();
  expect(asked.filter((url) => new URL(url, window.location.href).pathname.startsWith('/api'))).toEqual([]);
});

// A view holds the same tasks on every client: one naming a computer's own repositories holds no runner
// task anywhere.
it('keeps the person\'s saved views and appearance at the hub, follows another client\'s change, and starts the next page in the last appearance', async () => {
  const { client, keep, signal } = hub();
  const first = renderWeb();
  await screen.findByRole('button', { name: 'Open Log the checkout totals' });
  act(() => signal({ kind: 'connected' } as HubSignal));
  // Until the person chooses, each device's own light or dark, on every client.
  await waitFor(() => expect(document.documentElement.dataset.mode).toBeUndefined());

  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  const editor = within(await screen.findByRole('dialog', { name: 'New saved view' }));
  // The browser has none of This computer's repositories to name.
  expect(editor.queryByRole('group', { name: 'Repositories' })).toBeNull();
  fireEvent.change(editor.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mine to check' } });
  fireEvent.click(editor.getByRole('checkbox', { name: 'In review' }));
  fireEvent.click(editor.getByRole('button', { name: 'Save view' }));
  expect((await screen.findByRole('tab', { name: 'Mine to check' })).getAttribute('aria-selected')).toBe('true');
  expect(client.createView).toHaveBeenCalledWith({ name: 'Mine to check', color: 'NEUTRAL', repositoryIds: [], workflowPhases: ['IN_REVIEW'], locations: [] });
  expect(screen.queryByRole('button', { name: 'Open Log the checkout totals' })).toBeNull();

  // The person's desktop saves a view naming its own repositories: it holds none of the team's tasks, here as there.
  act(() => {
    keep((current) => ({ views: [{ id: 'view-desktop', name: 'Working on', color: 'BLUE', repositoryIds: ['repo-on-dana-mac'], workflowPhases: ['IN_PROGRESS'],
      locations: [], createdAt: TEST_NOW, updatedAt: TEST_NOW }, ...current.views] }));
    signal({ kind: 'preferences' } as HubSignal);
  });
  fireEvent.click(await screen.findByRole('tab', { name: 'Working on' }));
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Working on' }).getAttribute('aria-selected')).toBe('true'));
  expect(screen.queryByRole('button', { name: 'Open Log the checkout totals' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Mine to check' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Appearance' }));
  fireEvent.click(screen.getByRole('button', { name: 'Light' }));
  await waitFor(() => expect(document.documentElement.dataset.mode).toBe('light'));
  expect(client.changeAppearance).toHaveBeenCalledWith({ theme: 'light' });
  first.unmount();

  // The page loads again, from index.html's own start: the last appearance applies before the hub answers.
  document.documentElement.dataset.mode = 'dark';
  client.preferences.mockImplementation(() => new Promise(() => undefined));
  renderWeb();
  expect(document.documentElement.dataset.mode).toBe('light');
});

const RUN_ID = '0b9e7c1e-1f4f-4d3e-9a51-6d2f3c4b5a61';
const SESSION_ID = '7c2d1e4f-3a5b-4c6d-8e9f-0a1b2c3d4e5f';
/**
 * Sam's task after its first turn, its worktree on the runner as `worktree` says: the composer,
 * Ask, Debug and the worktree's steps are his.
 */
function turnTaken(host: TeamTask['host']['state'] = 'ONLINE', detail: Partial<TaskDetailSnapshot> = {}, worktree: 'PRESENT' | 'MISSING' = 'PRESENT') {
  const run = makeRunRecord({ id: RUN_ID, taskId: task.taskId, sessionId: SESSION_ID, status: 'COMPLETED', endedAt: TEST_NOW });
  return driven(host, undefined, undefined, {
    task: { workflowPhase: 'IN_PROGRESS', currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1', currentRunId: RUN_ID },
    runs: [run],
    detail: {
      worktrees: [{
        id: 'worktree-1', taskId: task.taskId, repositoryId: 'repo-1', iterationId: 'iteration-1', ownership: 'MANAGED', worktreePath: '/srv/runner/work/task-1',
        branchName: 'task-monki/log-totals', baseRef: 'main', baseSha: 'a'.repeat(40), status: worktree, createdAt: TEST_NOW, updatedAt: TEST_NOW
      }],
      ...detail
    } as Partial<TaskDetailSnapshot>
  });
}

// Catches files that never reach the runner with the call that stages them, files sent as another draft's,
// or a message that goes without them.
it('stages the driver\'s files on the runner with the call that carries them, then sends them with the message', async () => {
  const { client, command } = turnTaken();
  const draftId = '3f6c2a1b-9d8e-4f7a-b6c5-d4e3f2a1b0c9';
  command.mockImplementation(async (op, input, commandId) => {
    const files = (input as { attachments?: Array<{ clientToken: string; displayName: string; byteCount: number; sha256: string }> }).attachments;
    return { outcome: { commandId, taskId: task.taskId, status: 'APPLIED', ...(op === 'stageTaskAttachmentBatch' ? { result: {
      id: draftId, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      attachments: files!.map((file, ordinal) => ({ id: 'e1d2c3b4-a5f6-4e7d-8c9b-0a1f2e3d4c5b', draftId, ordinal, displayName: file.displayName, kind: 'text',
        mediaType: 'text/plain', byteCount: file.byteCount, sha256: file.sha256, createdAt: TEST_NOW, clientToken: file.clientToken }))
    } } : {}) } };
  });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  const notes = new TextEncoder().encode('Totals once.');
  const file = new File([notes], 'notes.txt', { type: 'text/plain' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => notes.slice().buffer });
  const composer = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.paste(composer, { clipboardData: { getData: () => '', items: [{ kind: 'file', getAsFile: () => file }] } });

  // The call names each file by its size and digest; its bytes go beside it, never in it.
  await waitFor(() => expect(command).toHaveBeenCalledWith('stageTaskAttachmentBatch', expect.anything(), expect.any(String)));
  const staging = client.call.mock.calls.find((call) => call[1] === 'stageTaskAttachmentBatch')!;
  expect(staging[2].input).toEqual({ taskId: task.taskId, attachments: [{
    clientToken: expect.any(String), displayName: 'notes.txt', declaredMediaType: 'text/plain', byteCount: notes.byteLength,
    sha256: createHash('sha256').update(notes).digest('hex')
  }] });
  expect([...staging[2].bytes!]).toEqual([...notes]);
  expect(await screen.findByText('notes.txt')).toBeTruthy();

  fireEvent.change(composer, { target: { value: 'Use these notes.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith('continueRun', { taskId: task.taskId, runId: RUN_ID, instruction: 'Use these notes.', attachmentDraftId: draftId }, expect.any(String)));
});

// Catches an Ask that offers a model the runner never runs, or takes a question while the runner is away,
// which it never answers.
it('asks the runner on its own model, says when the runner went away before answering, and holds Ask while it is offline', async () => {
  const { command, signal, client } = turnTaken();
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Ask' }));
  const ask = await screen.findByRole('complementary', { name: 'Ask about the task' });
  expect(within(ask).queryByRole('button', { name: /^Ask model/u })).toBeNull();
  // The runner goes away before it answers whether it took the question: the question stays in the
  // thread, saying so, and its Retry asks again in the same thread under the same id.
  command.mockImplementationOnce(async (_op, _input, commandId) => ({ held: commandId }));
  fireEvent.change(within(ask).getByRole('textbox'), { target: { value: 'Why once?' } });
  fireEvent.keyDown(within(ask).getByRole('textbox'), { key: 'Enter', ctrlKey: true });
  expect((within(ask).getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  const reason = (await within(ask).findAllByText(/The runner went away before it said whether this was done/u))[0]!;
  fireEvent.click(within(reason.parentElement!).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(command).toHaveBeenCalledTimes(2));
  const [first, again] = command.mock.calls.filter((call) => call[0] === 'askSideQuestion');
  expect(again![1]).toEqual(first![1]);

  // Away, the runner takes no question: Ask stays open, takes typing, holds Send and says why.
  client.tasks.mockResolvedValue([{ ...task, driver: sam, host: { ...task.host, state: 'OFFLINE' } }]);
  act(() => signal({ kind: 'directory' }));
  await waitFor(() => expect(within(ask).getByText('linux-runner has not connected yet')).toBeTruthy());
  fireEvent.change(within(ask).getByRole('textbox'), { target: { value: 'Is the retry bounded?' } });
  expect(within(ask).getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
});

// Catches a worktree prepared from this computer's branches rather than the runner's remote, or from a
// base named in a shape the runner refuses.
it('prepares a runner task\'s worktree from a branch of the runner\'s remote the driver chose', async () => {
  const main = 'a'.repeat(40);
  const release = 'b'.repeat(40);
  // Its worktree was removed before its first turn.
  const { command, query, client, signal } = driven('ONLINE', undefined, undefined, {
    task: { currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1' }, runs: [],
    detail: { worktrees: [{
      id: 'worktree-1', taskId: task.taskId, repositoryId: 'repo-1', iterationId: 'iteration-1', ownership: 'MANAGED', worktreePath: '/srv/runner/work/task-1',
      branchName: 'task-monki/log-totals', baseRef: 'main', baseSha: main, status: 'REMOVED', createdAt: TEST_NOW, updatedAt: TEST_NOW
    }], repository: { id: 'repo-1', kind: 'FOLDER', name: 'web-app', path: '/srv/web-app', status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW } } as Partial<TaskDetailSnapshot>
  });
  query.mockImplementation(async (op) => {
    if (op !== 'inspectWorktreePreparation') throw new HostRequestError('The runner serves no such read here.', 'NOT_FOUND', false, 404);
    return { value: { mode: 'CREATE', taskId: task.taskId, repositoryName: 'web-app', bases: [
      { refName: 'refs/heads/main', displayName: 'origin/main', sha: main, current: true },
      { refName: 'refs/heads/release', displayName: 'origin/release', sha: release, current: false }
    ] } };
  });
  command.mockImplementation(async (_op, _input, commandId) => ({ outcome: { commandId, taskId: task.taskId, status: 'APPLIED', result: { outcome: 'PREPARED' } } }));
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const slot = await screen.findByRole('region', { name: 'Current step' });
  // Another base than the default is chosen in the task's menu, before the first turn.
  fireEvent.keyDown((await screen.findAllByRole('button', { name: 'Task options for Log the checkout totals' }))[0]!, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose base…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Prepare worktree' });
  // The runner's remote's branches, its default chosen first.
  const bases = within(dialog).getByRole('combobox') as HTMLSelectElement;
  expect([...bases.options].map((option) => option.textContent)).toEqual([expect.stringContaining('origin/main'), expect.stringContaining('origin/release')]);
  expect(bases.value).toBe('refs/heads/main');
  fireEvent.change(bases, { target: { value: 'refs/heads/release' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Prepare worktree' }));
  await waitFor(() => expect(command).toHaveBeenCalledWith('prepareWorktree', {
    taskId: task.taskId, intent: 'CREATE', baseRef: 'refs/heads/release', expectedBaseSha: release
  }, expect.any(String)));

  // Away, the runner prepares nothing: the step keeps its place, held, and says why.
  client.tasks.mockResolvedValue([{ ...task, driver: sam, host: { ...task.host, state: 'OFFLINE' } }]);
  act(() => signal({ kind: 'directory' }));
  await waitFor(() => expect((within(slot).getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(true));
  expect(within(slot).getAllByText('linux-runner has not connected yet').length).toBeGreaterThan(0);
});

// Catches a repository reader who cannot open a runner task's turn in Debug, or a raw provider event read
// by a reference the runner never gave.
it('opens a turn in Debug and reads its raw provider event from the runner by the locator the runner gave', async () => {
  const locator = { serverInstanceId: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', sequence: 7, direction: 'INBOUND' as const, recordedAt: TEST_NOW };
  const item = makeAgentItemRecord({ taskId: task.taskId, runId: RUN_ID, sessionId: SESSION_ID, payload: { text: 'Totals are logged once.' }, rawMessage: locator as never });
  const { query } = turnTaken('ONLINE', { agentItems: [item] });
  query.mockImplementation(async (op, input) => {
    if (op !== 'readProtocolMessage') throw new HostRequestError('The runner serves no such read here.', 'NOT_FOUND', false, 404);
    expect(input).toEqual({ taskId: task.taskId, reference: locator });
    return { value: { raw: '{"method":"item/completed","cwd":"[runner folder]"}' } };
  });
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Agent' }));
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Response details' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /Open in Debug/u }));
  expect(await screen.findByRole('tab', { name: 'Debug', selected: true })).toBeTruthy();
  const event = screen.getAllByText('Raw provider event #7')[0]!.closest('details')!;
  event.open = true;
  fireEvent(event, new Event('toggle'));
  expect(await within(event).findByText(/"method": "item\/completed"/u)).toBeTruthy();
  expect(query).toHaveBeenCalledWith('readProtocolMessage', { taskId: task.taskId, reference: locator });
});

// Catches a missing worktree that leaves the driver no way back, or a Restore that does nothing while the
// runner is away.
it('offers a runner task\'s driver Restore worktree for a worktree gone missing, held while the runner is offline', async () => {
  const repository = { id: 'repo-1', kind: 'FOLDER', name: 'web-app', path: '/srv/web-app', status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW };
  const { client, signal, query } = turnTaken('ONLINE', { repository } as Partial<TaskDetailSnapshot>, 'MISSING');
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  const slot = await screen.findByRole('region', { name: 'Current step' });
  const restore = await within(slot).findByRole('button', { name: 'Restore worktree' }) as HTMLButtonElement;
  expect(restore.disabled).toBe(false);
  fireEvent.click(restore);
  await waitFor(() => expect(query).toHaveBeenCalledWith('inspectWorktreePreparation', { taskId: task.taskId }));

  client.tasks.mockResolvedValue([{ ...task, driver: sam, host: { ...task.host, state: 'OFFLINE' } }]);
  act(() => signal({ kind: 'directory' }));
  await waitFor(() => expect((within(slot).getByRole('button', { name: 'Restore worktree' }) as HTMLButtonElement).disabled).toBe(true));
  expect(within(slot).getAllByText('linux-runner has not connected yet').length).toBeGreaterThan(0);
});

it('offers a teammate Point on a serving runner preview before any window is open, opens the preview and points once its page answers', async () => {
  const fixture = driven('ONLINE', undefined, undefined, { runs: [] }, dana, { preview: { state: 'SERVING' } });
  const origin = 'https://pabc.previews.invalid';
  Object.assign(fixture.client, { openPreview: vi.fn(async () => ({ origin, url: `${origin}/__tm/enter?ticket=t-1` })) });
  const posted: unknown[] = [];
  const target = { closed: false, location: { href: '' }, postMessage: (message: unknown) => posted.push(message), focus: vi.fn(), close: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(target as unknown as Window);
  renderWeb();
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Preview' }));
  // Point stands beside Open app while the preview serves, though no window is open yet.
  fireEvent.click(await screen.findByRole('button', { name: 'Point' }));
  expect(open).toHaveBeenCalledOnce();
  await waitFor(() => expect(target.location.href).toBe(`${origin}/__tm/enter?ticket=t-1`));
  expect(posted).toEqual([]);
  // Its page answers: pointing starts there, without a second click.
  window.dispatchEvent(Object.assign(new Event('message'), { origin, source: target, data: { type: 'task-monki.preview.ready', version: 1, path: '/' } }));
  await waitFor(() => expect(posted).toContainEqual({ type: 'task-monki.preview.point', version: 1 }));
});
