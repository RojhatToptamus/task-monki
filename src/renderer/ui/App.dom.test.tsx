import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  TASK_STORE_SCHEMA_VERSION,
  type Board,
  type BoardSnapshot,
  type CreateBoardRequest,
  type PreviewRecipeGenerationDraft,
  type TaskDetailSnapshot
} from '../../shared/contracts';
import { DEFAULT_PERSON_APPEARANCE } from '../../shared/personPreferences';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import type { HostStatus } from '../../shared/host/desktopHost';
import type { HubClient, TeamTask } from '../api/hubClient';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { CLAUDE_AGENT_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { localTestPlatform, renderApp, testHost, testHubAccount } from '../../testSupport/hostTestKit';
import { makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import type { HubAccountState, LocalEngine, Platform } from '../api/platform/platform';
import { HostRequestError } from '../api/hostTransports';
import { App } from './App';
import { AppProviders } from './AppProviders';

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

const repository = { id: 'repository-1', kind: 'FOLDER' as const, name: 'billing', path: '/tmp/billing', status: 'AVAILABLE' as const, remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW };
const task = makeTaskRecord({
  id: 'task-1', title: 'Round the tax', repositoryId: repository.id, workflowPhase: 'IN_PROGRESS',
  currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1', projection: { worktree: 'PRESENT' }
});
const worktree = {
  id: 'worktree-1', taskId: task.id, repositoryId: repository.id, iterationId: 'iteration-1', ownership: 'MANAGED' as const,
  worktreePath: '/tmp/billing-task', branchName: 'task/round-the-tax', baseRef: 'main', baseSha: 'abc123', status: 'PRESENT' as const,
  createdAt: TEST_NOW, updatedAt: TEST_NOW
};
const board: BoardSnapshot = { schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [repository], boards: [], tasks: [task], interactionRequests: [] } as unknown as BoardSnapshot;
const none = Object.fromEntries(['taskInstructions', 'iterations', 'gitSnapshots', 'githubRepositories', 'branchPublications', 'pullRequests', 'ciRollups',
  'reviewRollups', 'mergeSnapshots', 'runs', 'agentServers', 'agentSessions', 'agentItems', 'agentPlanRevisions', 'agentUsageSnapshots',
  'agentSettingsObservations', 'agentSubagentObservations', 'interactionRequests', 'previewGenerations', 'events', 'artifacts', 'attachments', 'textExcerpts']
  .map((key) => [key, []]));
const page: TaskDetailPage = {
  kind: 'FULL',
  detail: { ...none, schemaVersion: TASK_STORE_SCHEMA_VERSION, task, repository, worktrees: [worktree] } as unknown as TaskDetailSnapshot,
  paging: { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
};

/** This computer with one task on its board, as the desktop app reaches it; and with the operations given. */
function localHost(ops: Record<string, unknown> = {}) {
  return testHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }),
    getAppSettings: async () => ({ ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id }),
    getExternalToolStatus: async () => ({ tools: {}, refreshedAt: TEST_NOW }),
    getBoardSnapshot: async () => board,
    listDiscourseConversations: async () => ({ conversations: [] }),
    listDesigns: async () => [],
    getTaskDetail: vi.fn(async () => page),
    getApplicationPreview: async () => ({ name: 'billing', hasConfigurationFile: true }),
    inspectApplicationPreviewSetup: async () => ({ projectDirectory: '/tmp/billing-task', recommendations: [], facts: [] }),
    inspectApplicationPreviewConfiguration: async () => ({ description: undefined }),
    readApplicationPreviewFile: vi.fn(async () => ({ original: { name: 'preview.yaml', text: 'name: billing\n' } })),
    getPreviewRecipeGeneration: async () => ({ taskId: task.id, status: 'EMPTY' }),
    inspectOpenTarget: async () => ({
      target: { type: 'worktree', kind: 'directory' }, apps: [], preferredAppId: 'default', revealLabel: 'Reveal in Finder',
      canOpen: true, canReveal: true, canOpenTerminal: true, canCopyFileContents: false
    }),
    ...ops
  });
}

const menuOf = async (name: string) => {
  fireEvent.keyDown(await screen.findByRole('button', { name }), { key: 'ArrowDown' });
  return within(await screen.findByRole('menu', { name }));
};
const nextFrame = () => act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });

it('reads the proposal a task\'s Preview conversation left from its host as its Preview tab shows, and again when the host says it changed', async () => {
  const draft = { id: 'draft-1', yaml: 'name: billing\ntype: static\ndirectory: .\n' } as PreviewRecipeGenerationDraft;
  // The proposal the conversation left while no page showed the task stays with the host.
  const getPreviewRecipeGeneration = vi.fn(async () => ({ taskId: task.id, status: 'READY' as const, draft }));
  const host = localHost({ getPreviewRecipeGeneration });
  renderApp(localTestPlatform(host));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  // Nothing else on the page uses it: a task opened on another tab does not read it (through a hub, a request each time).
  // The page's skeleton draws the same tabs, waiting (inert, which jsdom does not apply), until the task is read.
  await waitFor(() => expect(screen.queryByRole('main', { name: 'Loading task' })).toBeNull());
  const preview = await screen.findByRole('tab', { name: 'Preview' });
  expect(getPreviewRecipeGeneration).not.toHaveBeenCalled();
  fireEvent.click(preview);
  // The Preview panel takes the proposal up as it opens: it reads the file the proposal replaces.
  await waitFor(() => expect(host.ops.readApplicationPreviewFile).toHaveBeenCalledWith({ taskId: task.id, draftId: 'draft-1' }));
  // The host says it changed, not how (its event carries no proposal): the page reads it again.
  const reads = getPreviewRecipeGeneration.mock.calls.length;
  getPreviewRecipeGeneration.mockResolvedValue({ taskId: task.id, status: 'READY', draft: { ...draft, id: 'draft-2' } });
  act(() => host.emit({ type: 'preview.recipe-generation.updated', scope: { kind: 'TASK', taskId: task.id }, taskId: task.id, at: TEST_NOW, payload: null }));
  await waitFor(() => expect(getPreviewRecipeGeneration.mock.calls.length).toBeGreaterThan(reads));
  await waitFor(() => expect(host.ops.readApplicationPreviewFile).toHaveBeenCalledWith({ taskId: task.id, draftId: 'draft-2' }));
});

it('names the task as its board lists it while its page reads the rest', async () => {
  renderApp(localTestPlatform(localHost({ getTaskDetail: () => new Promise(() => undefined) })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  const loading = await screen.findByRole('main', { name: 'Loading task' });
  expect(within(loading).getByRole('heading', { name: task.title })).toBeTruthy();
});

it('says once why archiving failed: in a toast, since the menu it was chosen in has closed', async () => {
  const transitionTask = vi.fn(async () => { throw new Error('Stop the running turn before archiving.'); });
  renderApp(localTestPlatform(localHost({ transitionTask })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  fireEvent.click((await menuOf(`Task options for ${task.title}`)).getByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(screen.getAllByText('Stop the running turn before archiving.')).toHaveLength(1));
  expect(within(screen.getByRole('main')).queryByText('Stop the running turn before archiving.')).toBeNull();
});

it('keeps the focus in the app when the task open on its page is deleted there', async () => {
  let tasks = [task];
  let listed: () => void = () => undefined;
  let lists = Promise.resolve();
  const getBoardSnapshot = vi.fn(async () => {
    const shown = tasks;
    await lists;
    return { ...board, tasks: shown };
  });
  const deleteTask = vi.fn(async () => {
    tasks = [];
    // The lists are read again slowly: the deleted task's card shows a moment longer.
    lists = new Promise((resolve) => { listed = resolve; });
    return { taskId: task.id, removedWorktree: false };
  });
  renderApp(localTestPlatform(localHost({ getBoardSnapshot, deleteTask })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  fireEvent.click((await menuOf(`Task options for ${task.title}`)).getByRole('menuitem', { name: 'Delete…' }));
  const dialog = await screen.findByRole('dialog', { name: /^Delete task/u });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
  await waitFor(() => expect(deleteTask).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await nextFrame();
  await act(async () => { listed(); });
  await waitFor(() => expect(screen.queryByRole('button', { name: `Open ${task.title}` })).toBeNull());
  await nextFrame();
  expect(document.activeElement).not.toBe(document.body);
});

it('shows a notice the task page raises in the toast region', async () => {
  const transitionTask = vi.fn(async () => undefined);
  const reopenTask = vi.fn(async () => undefined);
  renderApp(localTestPlatform(localHost({ transitionTask, reopenTask })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  fireEvent.click((await menuOf(`Task options for ${task.title}`)).getByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(transitionTask).toHaveBeenCalledWith({ taskId: task.id, toPhase: 'ARCHIVED' }));
  const notice = await screen.findByText('Task archived.');
  expect(notice.closest('.tm-notifier')).not.toBeNull();
  // Archive takes no confirm: its toast's Undo reopens the task in the phase it left.
  fireEvent.click(within(notice.closest('.tm-notifier__item') as HTMLElement).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(reopenTask).toHaveBeenCalledWith({ taskId: task.id }));
});

/** A team's hub with one runner task, which the person reads without the repository: its place in the team. */
function teamHub(): HubClient {
  const shared: TeamTask = {
    taskId: 'task-2', kind: 'TASK', organizationId: 'org_acme', title: 'Log the checkout totals', workflowPhase: 'IN_PROGRESS',
    createdBy: null, driver: null, leaseVersion: 1, receivedSequence: 0, requests: { waiting: 0, toCheck: 0 }, attention: null,
    deletion: null, preview: { state: 'STOPPED' }, host: { hostId: 'host_1', name: 'linux-runner', state: 'ONLINE', lastSeenAt: null }
  };
  return {
    me: async () => ({
      user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' }, invitations: [],
      memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role: 'member', canDrive: false, repositoryRead: false }]
    }),
    tasks: async () => [shared],
    runners: async () => [],
    connect: () => ({ watch() {}, unwatch() {}, close() {}, takeWheel: async () => ({}) }),
    call: async (_hostId: string, op: string) => (op === 'getTaskDetail'
      ? { value: { kind: 'SAFE', taskId: shared.taskId, title: shared.title, workflowPhase: 'IN_PROGRESS' } }
      : Promise.reject(new Error(`The test hub does not answer ${op}.`))),
    requests: async () => ({ requests: [], others: 0, driving: false }),
    kept: async () => [],
    team: async (organizationId: string) => ({ organizationId, organizationName: 'Acme team', role: 'member', members: [], invitations: [], runners: [] }),
    devices: async () => [],
    preferences: async () => ({ appearance: DEFAULT_PERSON_APPEARANCE, views: [], revision: 0 })
  } as unknown as HubClient;
}

it('keeps a runner\'s task usable while This computer\'s engine is stopped, which shows only in This computer\'s parts, under their heads', async () => {
  const stopped: HostStatus = { state: 'stopped', reason: 'CRASHED', message: 'It stopped three times.', details: '' };
  const engine = { status: () => stopped, onStatus: () => () => undefined, restart: vi.fn(async () => undefined), revealData: vi.fn(async () => undefined) };
  const host = localHost();
  const platform = localTestPlatform(host, { hub: testHubAccount({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' }, teamHub()) });
  renderApp({ ...platform, local: { host: platform.local!.host, engine } });
  const title = 'Task Monki keeps stopping on this computer';

  // The lists stay, with the team's task and one notice above them: it opens on its page, from the hub.
  expect(within(await screen.findByRole('alert')).getByText(title)).toBeTruthy();
  // Holding only the team's part, the Inbox gives no all-clear.
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));
  expect(within(await screen.findByRole('alert')).getByText(title)).toBeTruthy();
  expect(screen.queryByText('Approvals, questions and failed runs appear here.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open Log the checkout totals' }));
  expect(await screen.findByRole('heading', { name: 'Log the checkout totals' })).toBeTruthy();
  expect(screen.queryByText(title)).toBeNull();

  // This computer's own page keeps its head, the stopped state under it, and its one step.
  fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
  expect(await screen.findByRole('heading', { name: 'Designs' })).toBeTruthy();
  const block = await screen.findByRole('alert');
  expect(within(block).getByRole('heading', { name: title })).toBeTruthy();
  expect(within(block).queryByRole('button', { name: 'Quit' })).toBeNull();
  fireEvent.click(within(block).getByRole('button', { name: 'Restart' }));
  expect(engine.restart).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
  // Its tasks are listed as last read, but nothing on them goes to its host: no menu. The person's
  // saved views are the hub's while they are signed in, so a new one waits for nothing here.
  await screen.findByRole('button', { name: `Open ${task.title}` });
  expect(screen.queryByRole('button', { name: `Task options for ${task.title}` })).toBeNull();
  expect(screen.getByRole('button', { name: 'New view' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: `Open ${task.title}` }));
  // Its task's page keeps the task's title, with the stopped state in place of its content.
  expect(await screen.findByRole('heading', { name: task.title })).toBeTruthy();
  expect(screen.getByRole('heading', { name: title })).toBeTruthy();
  expect(host.ops.getTaskDetail).not.toHaveBeenCalled();
  // The rail and the title bar stay usable throughout.
  expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false);
  // So is their appearance, and Settings › Account stays.
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Appearance' }));
  expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Light' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: title })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  expect(await screen.findByText(/sam@example\.invalid/u)).toBeTruthy();
});

it('keeps a signed-out desktop\'s saved views on This computer, and a signed-in person\'s at the hub, as they sign in and out', async () => {
  const view = (id: string, name: string, repositoryIds: string[]): Board => ({
    id, name, color: 'NEUTRAL', repositoryIds, workflowPhases: ['IN_PROGRESS'], locations: [], createdAt: TEST_NOW, updatedAt: TEST_NOW
  });
  const createBoard = vi.fn();
  const host = localHost({ getBoardSnapshot: async () => ({ ...board, boards: [view('view-mac', 'On this Mac', [])] }), createBoard });
  // The person's view at the hub, made on another computer too: This computer applies the repository it knows.
  const everywhere = view('view-hub', 'Everywhere', ['repo-on-another-mac', repository.id]);
  const createView = vi.fn(async (input: CreateBoardRequest) => ({
    appearance: DEFAULT_PERSON_APPEARANCE, views: [view('view-new', input.name, input.repositoryIds), everywhere], revision: 2,
    view: view('view-new', input.name, input.repositoryIds)
  }));
  const hub = { ...teamHub(), preferences: async () => ({ appearance: DEFAULT_PERSON_APPEARANCE, views: [everywhere], revision: 1 }), createView } as unknown as HubClient;
  let state: HubAccountState = { status: { state: 'SIGNED_OUT' } };
  const heard = new Set<() => void>();
  const move = (next: HubAccountState) => act(() => {
    state = next;
    for (const listener of heard) listener();
  });
  const account = { ...testHubAccount({ state: 'SIGNED_OUT' }), state: () => state, subscribe: (listener: () => void) => { heard.add(listener); return () => heard.delete(listener); } };
  renderApp(localTestPlatform(host, { hub: account }));

  expect(await screen.findByRole('tab', { name: 'On this Mac' })).toBeTruthy();
  move({ status: { hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' }, client: hub });
  fireEvent.click(await screen.findByRole('tab', { name: 'Everywhere' }));
  expect(screen.queryByRole('tab', { name: 'On this Mac' })).toBeNull();
  expect(await screen.findByRole('button', { name: `Open ${task.title}` })).toBeTruthy();

  // A new view goes to the hub, not to This computer.
  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  const editor = within(await screen.findByRole('dialog', { name: 'New saved view' }));
  fireEvent.change(editor.getByRole('textbox', { name: 'Name' }), { target: { value: 'Billing' } });
  fireEvent.click(editor.getByRole('button', { name: 'Save view' }));
  expect(await screen.findByRole('tab', { name: 'Billing' })).toBeTruthy();
  expect(createView).toHaveBeenCalledOnce();
  expect(createBoard).not.toHaveBeenCalled();

  move({ status: { state: 'SIGNED_OUT' } });
  expect(await screen.findByRole('tab', { name: 'On this Mac' })).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Everywhere' })).toBeNull();
});

it('offers data it cannot read only its folder, and keeps New task in place saying why it waits', async () => {
  const stopped: HostStatus = { state: 'stopped', reason: 'PROFILE_CORRUPT', message: 'The database disk image is malformed.', details: '' };
  const engine = { status: () => stopped, onStatus: () => () => undefined, restart: vi.fn(async () => undefined), revealData: vi.fn(async () => undefined) };
  // A host that never started answers nothing.
  const offline = () => vi.fn(async () => { throw new HostRequestError('This computer\'s host is not running.', 'HOST_OFFLINE', true, 503); });
  const getAppSettings = offline();
  const platform = localTestPlatform(localHost({ getAppSettings, getBoardSnapshot: offline(), getAgentRuntimeCatalog: offline(), getExternalToolStatus: offline() }));
  renderApp({ ...platform, local: { host: platform.local!.host, engine } });

  // Signed out, the lists hold only This computer's tasks: their head stays, the state takes their place,
  // and setup, which was never read, does not stand in for them.
  const block = await screen.findByRole('alert');
  await waitFor(() => expect(getAppSettings).toHaveBeenCalled());
  expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Set up Task Monki' })).toBeNull();
  expect(within(block).getByRole('heading', { name: 'Task Monki could not read this computer\'s data' })).toBeTruthy();
  expect(within(block).queryByRole('button', { name: 'Restart' })).toBeNull();
  fireEvent.click(within(block).getByRole('button', { name: 'Show data folder' }));
  expect(engine.revealData).toHaveBeenCalledOnce();
  // New task stays where it is, takes the focus, and says why it waits; it opens nothing.
  const newTask = screen.getByRole('button', { name: 'New task' });
  expect(newTask.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(newTask);
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => newTask.focus());
  expect((await screen.findByRole('tooltip')).textContent).toContain('Task Monki could not read this computer\'s data');
});

/** The app as main.tsx mounts it, with each commit recorded as what it then showed. */
function renderCommits(platform: Platform, shows: () => unknown) {
  const commits: unknown[] = [];
  render(<Profiler id="app" onRender={() => commits.push(shows())}><AppProviders><App platform={platform} /></AppProviders></Profiler>);
  return { since: () => { const start = commits.length; return () => commits.slice(start); } };
}

it('shows the page the rail asks for in the first commit, with no pass of the page it left', async () => {
  const designs = vi.fn(async () => []);
  const { since } = renderCommits(localTestPlatform(localHost({ listDesigns: designs, getDesignDraft: async () => null })),
    () => ({ designs: Boolean(document.querySelector('.tm-designs-main')), board: Boolean(document.querySelector('.tm-board')) }));
  await screen.findByRole('button', { name: `Open ${task.title}` });
  await waitFor(() => expect(designs).toHaveBeenCalledOnce());

  const afterRail = since();
  fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
  expect(afterRail()[0]).toEqual({ designs: true, board: false });
  // Designs opens the one way it opens: its list read again, as the rail's Designs asks.
  await waitFor(() => expect(designs).toHaveBeenCalledTimes(2));
});

it('opens Designs asked for while This computer\'s engine is stopped the one way, once the engine is back', async () => {
  let status: HostStatus = { state: 'stopped', reason: 'CRASHED', message: 'It stopped three times.', details: '' };
  const heard = new Set<() => void>();
  const engine: LocalEngine = {
    status: () => status,
    onStatus: (listener) => { heard.add(() => listener(status)); return () => heard.clear(); },
    restart: async () => undefined,
    revealData: async () => undefined
  };
  const designs = vi.fn(async () => []);
  const platform = localTestPlatform(localHost({ listDesigns: designs, getDesignDraft: async () => null }));
  renderApp({ ...platform, local: { host: platform.local!.host, engine } });
  await waitFor(() => expect(designs).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
  expect(await screen.findByRole('heading', { name: 'Task Monki keeps stopping on this computer' })).toBeTruthy();
  expect(designs).toHaveBeenCalledOnce();
  act(() => {
    status = { state: 'ready' };
    for (const listener of heard) listener();
  });
  await waitFor(() => expect(designs).toHaveBeenCalledTimes(2));
  expect(document.querySelector('.tm-designs-main')).not.toBeNull();
});

it('keeps a task New task created on This computer open on its page, though its board is read in the same pass', async () => {
  const created = makeTaskRecord({ id: 'task-new', title: 'Tidy the receipts', repositoryId: repository.id, workflowPhase: 'READY' });
  const model = {
    id: 'codex:test-model', runtimeId: 'codex', model: 'test-model', displayName: 'Test model', hidden: false, isDefault: true,
    supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text']
  };
  const runtime = {
    preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'), capabilities: codexCapabilities() },
    models: [model], refreshedAt: TEST_NOW
  };
  let tasks: unknown[] = [];
  const createTask = vi.fn(async () => {
    tasks = [created];
    return created;
  });
  const settings = { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id, defaultRuntimeId: 'codex', defaultModel: 'test-model' };
  const host = localHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [runtime], models: [model], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }),
    getAppSettings: async () => settings,
    updateAppSettings: async (patch: object) => ({ ...settings, ...patch }),
    getBoardSnapshot: async () => ({ ...board, tasks }),
    createTask,
    getTaskDetail: vi.fn(async () => ({ ...page, detail: { ...page.detail, task: created, worktrees: [] } })),
    getPreviewRecipeGeneration: async () => ({ taskId: created.id, status: 'EMPTY' })
  });
  renderApp(localTestPlatform(host));
  const newTask = await screen.findByRole('button', { name: 'New task' });
  await waitFor(() => expect((newTask as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(newTask);
  fireEvent.change(await screen.findByRole('textbox', { name: /title/iu }), { target: { value: created.title } });
  fireEvent.change(screen.getByRole('textbox', { name: /description|prompt/iu }), { target: { value: 'Tidy them.' } });
  const create = await screen.findByRole('button', { name: 'Create task in billing' });
  await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(host.ops.getTaskDetail).toHaveBeenCalled());

  // The page stays: its title, and Back to the lists.
  expect(await screen.findByRole('heading', { name: created.title })).toBeTruthy();
  await nextFrame();
  expect(screen.getByRole('heading', { name: created.title })).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false);
});

// An agent that is off lists no models, here as in the core.
it('opens New task on Implementation\'s agent while it is off, holding Create with why until an agent that is on is chosen', async () => {
  const claude = CLAUDE_AGENT_ACP_PROFILE.descriptor;
  const sonnet = {
    id: 'claude-agent-acp:sonnet', runtimeId: claude.id, model: 'sonnet', displayName: 'Sonnet', hidden: false, isDefault: true,
    supportedReasoningEfforts: [], serviceTiers: [], inputModalities: ['text']
  };
  const runtimes = [
    { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('DISABLED', 'Disabled'), capabilities: codexCapabilities() },
      models: [], refreshedAt: TEST_NOW },
    { preflight: { runtime: claude, readiness: createRuntimeReadiness('READY', 'Claude is ready.'), capabilities: { ...codexCapabilities(), runtimeId: claude.id } },
      models: [sonnet], refreshedAt: TEST_NOW }
  ];
  const createTask = vi.fn(async () => task);
  const settings = { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id,
    defaultRuntimeId: 'codex', defaultModel: 'test-model', disabledRuntimeIds: ['codex'] };
  const host = localHost({
    getAgentRuntimeCatalog: async () => ({ runtimes, models: [sonnet], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }),
    getAppSettings: async () => settings,
    updateAppSettings: async (patch: object) => ({ ...settings, ...patch }),
    getBoardSnapshot: async () => ({ ...board, tasks: [] }),
    createTask
  });
  renderApp(localTestPlatform(host));
  const newTask = await screen.findByRole('button', { name: 'New task' });
  await waitFor(() => expect((newTask as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(newTask);
  fireEvent.change(await screen.findByRole('textbox', { name: /title/iu }), { target: { value: 'Tidy the receipts' } });
  fireEvent.change(screen.getByRole('textbox', { name: /description|prompt/iu }), { target: { value: 'Tidy them.' } });
  const create = await screen.findByRole('button', { name: 'Create task in billing' }) as HTMLButtonElement;
  const model = await screen.findByRole('button', { name: 'Model: Codex' });
  expect(create.disabled).toBe(true);
  expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Codex is off');

  fireEvent.click(model);
  fireEvent.click(screen.getByRole('option', { name: 'Sonnet via Claude' }));
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
  expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ agentSettings: expect.objectContaining({ runtimeId: claude.id }) }));
});
