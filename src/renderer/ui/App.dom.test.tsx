import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  TASK_STORE_SCHEMA_VERSION,
  type BoardSnapshot,
  type PreviewRecipeGenerationDraft,
  type TaskDetailSnapshot
} from '../../shared/contracts';
import { mainChat } from '../../shared/chat';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import type { HostStatus } from '../../shared/host/desktopHost';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { CLAUDE_AGENT_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { localTestPlatform, renderApp, testHost } from '../../testSupport/hostTestKit';
import { makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import type { LocalEngine, Platform } from '../api/platform/platform';
import { LOCAL_FACTS } from '../api/hostClient';
import { HostRequestError } from '../api/hostTransports';
import { App } from './App';
import { AppProviders } from './AppProviders';
// The app loads this part by itself, which takes as long as the machine is busy. It is there before a test begins to wait for what it shows.
import './local/LocalWorkspaceRoot';
import { pieces } from '../parts/piece';
import { waits } from '../test/rank';

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

const removes = { forget: vi.fn(async () => undefined), delete: vi.fn(async () => undefined), withGitHub: vi.fn(async () => []), disallowGitHub: vi.fn(async () => undefined) };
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
const none = Object.fromEntries(['chatMessages', 'iterations', 'gitSnapshots', 'githubRepositories', 'branchPublications', 'pullRequests', 'ciRollups',
  'reviewRollups', 'mergeSnapshots', 'runs', 'agentServers', 'agentSessions', 'agentItems', 'agentPlanRevisions', 'agentUsageSnapshots',
  'agentSettingsObservations', 'agentSubagentObservations', 'interactionRequests', 'previewGenerations', 'events', 'artifacts', 'attachments', 'textExcerpts']
  .map((key) => [key, []]));
const page: TaskDetailPage = {
  kind: 'FULL',
  detail: { ...none, chats: [mainChat(task)], chatDrafts: {}, schemaVersion: TASK_STORE_SCHEMA_VERSION, task, repository, worktrees: [worktree] } as unknown as TaskDetailSnapshot,
  paging: { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
};

/** This computer with one task on its board, as the desktop app reaches it; and with the operations given. */
function localHost(ops: Record<string, unknown> = {}) {
  return testHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }),
    getAppSettings: async () => ({ ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id }),
    getExternalToolStatus: async () => ({ tools: {}, refreshedAt: TEST_NOW }),
    getBoardSnapshot: async () => board,
    listDesigns: async () => [],
    getTaskDetail: vi.fn(async () => page),
    getApplicationPreview: async () => ({ name: 'billing', hasConfigurationFile: true }),
    inspectApplicationPreviewSetup: async () => ({ projectDirectory: '/tmp/billing-task', recommendations: [], facts: [] }),
    inspectApplicationPreviewConfiguration: async () => ({ description: undefined }),
    readApplicationPreviewFile: vi.fn(async () => ({ original: { name: 'preview.yaml', text: 'name: billing\n' } })),
    getPreviewRecipeGeneration: async () => ({ taskId: task.id, status: 'EMPTY' }),
    inspectOpenTarget: async () => ({
      target: { type: 'worktree', kind: 'directory' }, apps: [], preferredAppId: 'default', revealLabel: 'Reveal in Finder',
      canOpen: true, canReveal: true, terminals: [{ id: 'terminal', label: 'Terminal' }], canCopyFileContents: false
    }),
    ...ops
  });
}

const menuOf = async (name: string) => {
  fireEvent.keyDown(await screen.findByRole('button', { name }), { key: 'ArrowDown' });
  return within(await screen.findByRole('menu', { name }));
};
const nextFrame = () => act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });

it('reads the proposal a task\'s Preview conversation left from its host as its Preview shows, and again when the host says it changed', async () => {
  const draft = { id: 'draft-1', yaml: 'name: billing\ntype: static\ndirectory: .\n' } as PreviewRecipeGenerationDraft;
  // The proposal the conversation left while no page showed the task stays with the host.
  const getPreviewRecipeGeneration = vi.fn(async () => ({ taskId: task.id, status: 'READY' as const, draft }));
  const host = localHost({ getPreviewRecipeGeneration });
  renderApp(localTestPlatform(host));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  // Nothing else on the page uses it: a task opened on another tab does not read it (through a hub, a request each time).
  // The page's skeleton draws the same tabs, waiting (inert, which jsdom does not apply), until the task is read.
  await waitFor(() => expect(screen.queryByRole('main', { busy: true })).toBeNull());
  const preview = await screen.findByRole('tab', { name: 'Preview' });
  expect(getPreviewRecipeGeneration).not.toHaveBeenCalled();
  fireEvent.click(preview);
  // The Preview panel takes the proposal up as it opens: it reads the file the proposal replaces.
  await waitFor(() => expect(host.ops.readApplicationPreviewFile).toHaveBeenCalledWith({ taskId: task.id, draftId: 'draft-1' }));
  // The host says it changed, not how (its event carries no proposal): the page reads it again.
  const reads = getPreviewRecipeGeneration.mock.calls.length;
  getPreviewRecipeGeneration.mockResolvedValue({ taskId: task.id, status: 'READY', draft: { ...draft, id: 'draft-2' } });
  act(() => host.emit({ type: 'preview.recipe-generation.updated', scope: { kind: 'TASK', taskId: task.id }, at: TEST_NOW, payload: null }));
  await waitFor(() => expect(getPreviewRecipeGeneration.mock.calls.length).toBeGreaterThan(reads));
  await waitFor(() => expect(host.ops.readApplicationPreviewFile).toHaveBeenCalledWith({ taskId: task.id, draftId: 'draft-2' }));
});

it('names the task as its board lists it while its page reads the rest', async () => {
  renderApp(localTestPlatform(localHost({ getTaskDetail: () => new Promise(() => undefined) })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  const loading = await screen.findByRole('main', { busy: true });
  expect(within(loading).getByRole('heading', { name: task.title })).toBeTruthy();
});

// A page that lays itself out only once its read answers grows and jumps under the person.
it('lays the board out while it is read, whatever the agents and tools take, and shows a task opened again at once', async () => {
  let answer: (snapshot: BoardSnapshot) => void = () => undefined;
  const getBoardSnapshot = vi.fn(() => new Promise<BoardSnapshot>((resolve) => { answer = resolve; }));
  const never = () => new Promise(() => undefined);
  let agents: (catalog: unknown) => void = () => undefined;
  const getAgentRuntimeCatalog = () => new Promise((resolve) => { agents = resolve; });
  const getTaskDetail = vi.fn(async () => page);
  const host = localHost({ getBoardSnapshot, getTaskDetail, getAgentRuntimeCatalog, getExternalToolStatus: never });
  const platform = localTestPlatform(host);
  renderApp({ ...platform, preferences: { ...platform.preferences!, known: () => ({ theme: 'dark', themePreset: 'graphite' }) } });
  const lanes = (await screen.findAllByRole('heading', { level: 3 })).map((lane) => lane.textContent);
  expect(lanes).toContain('In progress');
  await waitFor(() => expect(getBoardSnapshot).toHaveBeenCalled());
  await act(async () => answer(board));
  expect(screen.getAllByRole('heading', { level: 3 }).filter((name) => !name.closest('[data-opens]')).map((lane) => lane.textContent)).toEqual(lanes);
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  // The task is read and written in meanwhile. Only the step that starts its agent waits, and nothing
  // is said of an agent that was not asked yet.
  const step = within(await screen.findByRole('region', { name: 'Current step' }));
  const start = step.getByRole('button', { name: 'Start work' }) as HTMLButtonElement;
  expect(waits(start)).toBe(true);
  expect(start.getAttribute('aria-describedby')).toBeNull();
  await act(async () => agents({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }));
  await waitFor(() => expect(waits(start)).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  getTaskDetail.mockImplementation(never as never);
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  expect(screen.getByRole('region', { name: 'Current step' })).toBeTruthy();
});

it('goes back and forward through the places seen: a page, a task over it, and a page of Settings', async () => {
  renderApp(localTestPlatform(localHost()));
  const step = (name: 'Back' | 'Forward') => screen.getByRole('button', { name });
  const title = () => screen.getAllByRole('heading')[0]!.textContent;
  await screen.findByRole('button', { name: `Open ${task.title}` });
  expect(waits(step('Back'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: `Open ${task.title}` }));
  await screen.findByRole('region', { name: 'Current step' });
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(screen.getByRole('button', { name: 'Models' }));
  expect(screen.getByRole('heading', { name: 'Models' })).toBeTruthy();
  fireEvent.click(step('Back'));
  expect(screen.getByRole('heading', { name: 'Projects' })).toBeTruthy();
  fireEvent.keyDown(document.body, { code: 'BracketLeft', ctrlKey: true });
  expect(await screen.findByRole('region', { name: 'Current step' })).toBeTruthy();
  // It comes back on the tab that showed last.
  fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
  fireEvent.click(step('Forward'));
  fireEvent.click(step('Back'));
  expect((await screen.findByRole('tab', { name: 'Preview' })).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(step('Back'));
  expect(title()).toBe('Tasks');
  expect(waits(step('Back'))).toBe(true);
  fireEvent.click(step('Forward'));
  fireEvent.click(step('Forward'));
  fireEvent.keyDown(document.body, { code: 'BracketRight', ctrlKey: true });
  expect(screen.getByRole('heading', { name: 'Models' })).toBeTruthy();
  expect(waits(step('Forward'))).toBe(true);
});

it('goes through the lists and the saved views of Tasks with Back, and the rail leads to the one that showed last', async () => {
  const mine = { id: 'mine', name: 'Only mine', repositoryIds: [], workflowPhases: [], locations: [], createdAt: TEST_NOW, updatedAt: TEST_NOW };
  renderApp(localTestPlatform(localHost({ getBoardSnapshot: async () => ({ ...board, boards: [mine] }) })));
  const shows = (name: string) => waitFor(() => expect(screen.getByRole('tab', { name, selected: true })).toBeTruthy());
  fireEvent.click(await screen.findByRole('button', { name: 'Tasks' }));
  await shows('All');
  fireEvent.click(screen.getByRole('tab', { name: 'In review' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Only mine' }));
  await shows('Only mine');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await shows('In review');
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  await shows('Only mine');
  fireEvent.click(screen.getByRole('button', { name: 'Previews' }));
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'Only mine' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
  await shows('Only mine');
});

it('says that a review ended, but not where the person sees its result', async () => {
  const reviewed = (status: 'RUNNING' | 'PASSED') => ({ ...task, projection: { ...task.projection, agentReview: { status, effectiveStatus: status } } });
  let shown = reviewed('RUNNING');
  const getBoardSnapshot = vi.fn(async () => ({ ...board, tasks: [shown] }));
  const host = localHost({ getBoardSnapshot });
  const changes = async (status: 'RUNNING' | 'PASSED') => {
    shown = reviewed(status);
    const reads = getBoardSnapshot.mock.calls.length;
    act(() => host.emit({ type: 'task.updated', scope: { kind: 'TASK', taskId: task.id }, at: TEST_NOW, payload: null } as never));
    await waitFor(() => expect(getBoardSnapshot.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => undefined);
  };
  renderApp(localTestPlatform(host));
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  await screen.findByRole('region', { name: 'Current step' });
  await changes('PASSED');
  expect(screen.queryByText(`Review passed for ${task.title}`)).toBeNull();
  await changes('RUNNING');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await changes('PASSED');
  expect(await screen.findByText(`Review passed for ${task.title}`)).toBeTruthy();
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
  renderApp(localTestPlatform(localHost({ getBoardSnapshot, deleteTask, readIgnoredFiles: async () => [] })));
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  fireEvent.click((await menuOf(`Task options for ${task.title}`)).getByRole('menuitem', { name: 'Delete…' }));
  const dialog = await screen.findByRole('dialog', { name: /^Delete “/u });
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
  expect(notice.closest('[aria-live="polite"]')).not.toBeNull();
  // Archive takes no confirm: its toast's Undo reopens the task in the phase it left.
  fireEvent.click(within(notice.closest(pieces('toast')) as HTMLElement).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(reopenTask).toHaveBeenCalledWith({ taskId: task.id }));
});

it('offers data it cannot read only its folder, and keeps New task in place saying why it waits', async () => {
  const stopped: HostStatus = { state: 'stopped', reason: 'PROFILE_CORRUPT', message: 'The database disk image is malformed.', details: '' };
  const engine = { status: () => stopped, onStatus: () => () => undefined, restart: vi.fn(async () => undefined), startFresh: vi.fn(async () => undefined), revealData: vi.fn(async () => undefined) };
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

it('says once that this computer could not start, with the cause in Details, also when a call met it on its way down', async () => {
  const stopped: HostStatus = { state: 'stopped', reason: 'STARTUP', message: 'EACCES: permission denied, open \'storage\'', details: '' };
  const restart = vi.fn(async () => undefined);
  const engine = { status: () => stopped, onStatus: () => () => undefined, restart, startFresh: vi.fn(async () => undefined), revealData: vi.fn(async () => undefined) };
  const stopping = () => vi.fn(async () => { throw new HostRequestError('Task Monki is stopping.', 'HOST_STOPPING', true, 503); });
  const getBoardSnapshot = stopping();
  const platform = localTestPlatform(localHost({ getAppSettings: stopping(), getBoardSnapshot, getAgentRuntimeCatalog: stopping(), getExternalToolStatus: stopping() }));
  renderApp({ ...platform, local: { host: platform.local!.host, engine } });
  await waitFor(() => expect(getBoardSnapshot).toHaveBeenCalled());
  const said = within(await screen.findByRole('alert'));
  expect(said.getByRole('heading', { name: 'Task Monki could not start on this computer' })).toBeTruthy();
  expect(said.getByText(stopped.message)).toBeTruthy();
  expect(screen.queryByText('Task Monki is stopping.')).toBeNull();
  fireEvent.click(said.getByRole('button', { name: 'Restart' }));
  expect(restart).toHaveBeenCalledOnce();
});

it('asks before it stops the work of a server\'s older host, and then says how far the update is', async () => {
  let status: HostStatus = { state: 'stopped', reason: 'SERVER', server: 'my-server', failure: 'WORK', details: '0.7.0' };
  const heard = new Set<() => void>();
  const restart = vi.fn(async () => undefined);
  const engine: LocalEngine = {
    status: () => status, onStatus: (listener) => { heard.add(() => listener(status)); return () => heard.clear(); },
    restart, startFresh: async () => undefined, revealData: async () => undefined
  };
  const offline = () => vi.fn(async () => { throw new HostRequestError('The connection to my-server broke.', 'HOST_OFFLINE', true); });
  const platform = localTestPlatform(localHost({ getAppSettings: offline(), getBoardSnapshot: offline(), getAgentRuntimeCatalog: offline(), getExternalToolStatus: offline() }));
  renderApp({ ...platform, local: { host: platform.local!.host, engine } });

  const block = within(await screen.findByRole('alert'));
  expect(block.getByRole('heading', { name: 'my-server runs an older version' })).toBeTruthy();
  fireEvent.click(block.getByRole('button', { name: 'Stop the work and update' }));
  expect(restart).not.toHaveBeenCalled();
  const question = within(await screen.findByRole('dialog', { name: 'Stop the work on my-server?' }));
  fireEvent.click(question.getByRole('button', { name: 'Stop and update' }));
  expect(restart).toHaveBeenCalledWith({ stopWork: true });

  act(() => {
    status = { state: 'starting', server: 'my-server', installing: 40 };
    for (const listener of heard) listener();
  });
  // On the page, and as why New task waits.
  expect((await screen.findAllByText('Installing on my-server, 40%')).length).toBeGreaterThan(1);
});

it('names a server where it stands for this computer, takes a folder there by its path, and hides what is not there', async () => {
  const addRepository = vi.fn(async (folder: string) => ({ ...repository, name: 'shop', path: folder }));
  const planFolder = async ({ path }: { path: string }) => {
    if (path === '~/nothing') throw new Error('This folder does not exist.');
    return { kind: 'REPOSITORY' as const, folder: path, files: 0, top: [], leftOut: [], doubtful: [] };
  };
  const native = { chooseRepositoryFolder: vi.fn(async () => undefined), readClipboardImage: async () => undefined };
  const host = { ...localHost({
    addRepository, planFolder, readProjectPlace: async () => '~/code', getBoardSnapshot: async () => ({ ...board, repositories: [], tasks: [] }), listConnections: async () => [],
    getAppSettings: async () => ({ ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: false })
  }), native, facts: { ...LOCAL_FACTS, name: 'my-server', server: true as const } };
  renderApp({ ...localTestPlatform(host), local: { host } });

  expect(await screen.findByRole('heading', { name: 'my-server' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Add project' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add a project on my-server' }));
  // A path that is not right stays there to be corrected.
  fireEvent.change(dialog.getByRole('textbox', { name: 'Folder or GitHub repository' }), { target: { value: '~/nothing' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
  expect(await dialog.findByText('This folder does not exist.')).toBeTruthy();
  fireEvent.change(dialog.getByRole('textbox', { name: 'Folder or GitHub repository' }), { target: { value: ' ~/code/shop ' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(addRepository).toHaveBeenLastCalledWith('~/code/shop');
  expect(native.chooseRepositoryFolder).not.toHaveBeenCalled();

  expect(screen.queryByRole('button', { name: 'Designs' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(await screen.findByRole('button', { name: 'Secrets' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Updates' })).toBeNull();
  expect(screen.queryByText('This computer')).toBeNull();
});

it('says in the window\'s bar which computer shows, and writes the last words before it changes', async () => {
  const order: string[] = [];
  const updateChat = vi.fn(async ({ draft }: { draft?: string }) => { order.push(`kept ${draft}`); });
  const show = vi.fn(async (name?: string) => { order.push(`shows ${name}`); });
  const servers = { names: ['my-server'], add: vi.fn(async () => undefined), show, ...removes };
  const model = {
    id: 'codex:test-model', runtimeId: 'codex', model: 'test-model', displayName: 'Test model', hidden: false, isDefault: true,
    supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text']
  };
  const runtime = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'), capabilities: codexCapabilities() }, models: [model], refreshedAt: TEST_NOW };
  renderApp({ ...localTestPlatform(localHost({ updateChat, getAgentRuntimeCatalog: async () => ({ runtimes: [runtime], models: [model], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }) })), servers });
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  await screen.findByText('Worktree ready');
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'The last words' } });

  const menu = await menuOf('Computer: This computer');
  expect(menu.getAllByRole('menuitemradio').map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([['This computer', 'true'], ['my-server', 'false']]);
  fireEvent.click(menu.getByRole('menuitemradio', { name: 'my-server' }));
  await waitFor(() => expect(show).toHaveBeenCalledWith('my-server'));
  expect(order).toEqual(['kept The last words', 'shows my-server']);
});

it('asks before it leaves words that the server could not take, and stays with them', async () => {
  const model = {
    id: 'codex:test-model', runtimeId: 'codex', model: 'test-model', displayName: 'Test model', hidden: false, isDefault: true,
    supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text']
  };
  const runtime = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'), capabilities: codexCapabilities() }, models: [model], refreshedAt: TEST_NOW };
  const updateChat = vi.fn(async () => { throw new HostRequestError('There is no connection to my-server. Nothing was sent.', 'CONNECTION_LOST', true); });
  const show = vi.fn(async () => undefined);
  const host = { ...localHost({ updateChat, getAgentRuntimeCatalog: async () => ({ runtimes: [runtime], models: [model], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }) }), facts: { ...LOCAL_FACTS, name: 'my-server', server: true as const } };
  renderApp({ ...localTestPlatform(host), local: { host }, servers: { names: ['my-server'], shown: 'my-server', add: vi.fn(async () => undefined), show, ...removes } });
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  await screen.findByText('Worktree ready');
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'The last words' } });
  const leave = async () => {
    fireEvent.click((await menuOf('Computer: my-server')).getByRole('menuitemradio', { name: 'This computer' }));
    return within(await screen.findByRole('dialog', { name: 'Leave my-server?' }));
  };
  const question = await leave();
  expect(question.getByText('Your last words are not saved on my-server.')).toBeTruthy();
  fireEvent.click(question.getByRole('button', { name: 'Stay' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(show).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('The last words');
  fireEvent.click((await leave()).getByRole('button', { name: 'Leave without them' }));
  await waitFor(() => expect(show).toHaveBeenCalledWith(undefined));
});

it('says what goes and what stays before it deletes a server\'s host, and deletes only the one that shows', async () => {
  const talk = (state: string) => ({ taskId: 't', chatId: 'c', title: 'A chat', repositoryId: repository.id, kind: 'TALK', state, unread: false, answered: true, at: TEST_NOW, sides: [] });
  const remove = vi.fn(async () => { throw new Error('There is no connection to my-server. Nothing was deleted.'); });
  const [forget, disallowGitHub] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
  const host = { ...localHost({ listChats: async () => [talk('WORKING'), talk('QUIET'), { ...talk('NEEDS_PERSON'), kind: 'TASK' }] }), facts: { ...LOCAL_FACTS, name: 'my-server', server: true as const } };
  renderApp({ ...localTestPlatform(host), local: { host }, servers: { names: ['my-server', 'another'], shown: 'my-server', add: vi.fn(async () => undefined), show: vi.fn(async () => undefined), forget, delete: remove, withGitHub: vi.fn(async () => ['my-server']), disallowGitHub } });
  await screen.findByRole('button', { name: `Open ${task.title}` });
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Servers' }));
  await screen.findByRole('button', { name: 'Actions for another' });
  const other = await menuOf('Actions for another');
  expect(other.getByRole('menuitem', { name: /^Delete from server/u }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(other.getByRole('menuitem', { name: 'Remove from this app' }));
  await waitFor(() => expect(forget).toHaveBeenCalledWith('another'));

  // The one that can use GitHub loses that in its menu, and then the menu does not offer it.
  fireEvent.click((await menuOf('Actions for my-server')).getByRole('menuitem', { name: 'Take back GitHub access' }));
  expect(await screen.findByText('my-server cannot use GitHub any more.')).toBeTruthy();
  expect(disallowGitHub).toHaveBeenCalledWith('my-server');
  const mine = await menuOf('Actions for my-server');
  expect(mine.queryByRole('menuitem', { name: 'Take back GitHub access' })).toBeNull();
  fireEvent.click(mine.getByRole('menuitem', { name: 'Delete from server' }));
  const question = within(await screen.findByRole('dialog', { name: 'Delete Task Monki from my-server?' }));
  expect(question.getByText('This deletes 1 task and 2 chats, the settings and the agents\' sign-ins there. 2 running turns end.')).toBeTruthy();
  expect(question.getByText('Projects stay in their folders with their branches, and worktrees in ~/.task-monki/worktrees.')).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(question.getByRole('button', { name: 'Delete from server' }));
  // One that fails says so there.
  expect(await question.findByText('There is no connection to my-server. Nothing was deleted.')).toBeTruthy();
});

it('has no word of computers until a server is added, says what an agent there reaches, and keeps a wrong name to be corrected', async () => {
  const add = vi.fn(async (name: string) => { if (name === 'a b') throw new Error('ssh cannot use this name.'); });
  renderApp({ ...localTestPlatform(localHost()), servers: { names: [], add, show: vi.fn(async () => undefined), ...removes } });
  await screen.findByRole('button', { name: `Open ${task.title}` });
  expect(screen.queryByRole('button', { name: /^Computer/u })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Servers' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add server' }));
  expect(dialog.getByText('An agent there can reach everything that this account can reach.')).toBeTruthy();
  const name = dialog.getByRole('textbox', { name: 'SSH host' });
  fireEvent.change(name, { target: { value: 'a b' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
  expect(await dialog.findByText('ssh cannot use this name.')).toBeTruthy();
  fireEvent.change(name, { target: { value: 'my-server' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(add).toHaveBeenLastCalledWith('my-server'));
});

it('offers the path of a server\'s worktree, and no program here that would open it', async () => {
  const executeOpenTargetAction = vi.fn(async () => ({ ok: true, clipboardText: worktree.worktreePath }));
  const inspectOpenTarget = vi.fn(async () => ({
    target: { type: 'worktree', taskId: task.id, worktreeId: worktree.id }, displayPath: worktree.worktreePath, exists: true, canOpen: true, canReveal: true, canCopyFileContents: false,
    preferredAppId: 'default', apps: [{ id: 'default', label: 'Default app' }], terminals: [], revealLabel: 'Reveal in Finder'
  }));
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, 'clipboard'));
  const host = { ...localHost({ inspectOpenTarget, executeOpenTargetAction }), facts: { ...LOCAL_FACTS, name: 'my-server', server: true as const } };
  renderApp({ ...localTestPlatform(host), local: { host } });
  fireEvent.click(await screen.findByRole('button', { name: `Open ${task.title}` }));
  const menu = await menuOf(`Task options for ${task.title}`);
  await waitFor(() => expect(inspectOpenTarget).toHaveBeenCalled());
  const names = () => menu.getAllByRole('menuitem').map((item) => item.textContent);
  await waitFor(() => expect(names()).toContain('Copy path'));
  expect(names().filter((name) => /^Open|Reveal/u.test(name ?? ''))).toEqual([]);
  fireEvent.click(menu.getByRole('menuitem', { name: 'Copy path' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(worktree.worktreePath));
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
    () => ({ page: Boolean(document.querySelector('main')), board: [...document.querySelectorAll('h2')].some((title) => title.textContent === 'In Progress') }));
  await screen.findByRole('button', { name: `Open ${task.title}` });
  await waitFor(() => expect(designs).toHaveBeenCalledOnce());

  const afterRail = since();
  fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
  expect(afterRail()[0]).toEqual({ page: true, board: false });
  expect(afterRail().every((commit) => !(commit as { board: boolean }).board)).toBe(true);
  // Designs opens the one way it opens: its list read again, as the rail's Designs asks.
  await waitFor(() => expect(designs).toHaveBeenCalledTimes(2));
});

it('names no Designs where nothing can show them', async () => {
  const listDesigns = vi.fn(async () => []);
  const platform = localTestPlatform(localHost({ listDesigns, listChats: async () => [] }));
  renderApp({ ...platform, local: { host: platform.local!.host } });
  await screen.findByRole('button', { name: `Open ${task.title}` });
  expect(screen.queryByRole('button', { name: 'Designs' })).toBeNull();
  fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
  expect(await screen.findByRole('combobox', { name: 'Find a task, a chat or a page' })).toBeTruthy();
});

it('opens Designs asked for while This computer\'s engine is stopped the one way, once the engine is back', async () => {
  let status: HostStatus = { state: 'stopped', reason: 'CRASHED', message: 'It stopped three times.', details: '' };
  const heard = new Set<() => void>();
  const engine: LocalEngine = {
    status: () => status,
    onStatus: (listener) => { heard.add(() => listener(status)); return () => heard.clear(); },
    restart: async () => undefined,
    startFresh: async () => undefined,
    revealData: async () => undefined
  };
  const designs = vi.fn(async () => []);
  const platform = localTestPlatform(localHost({ listDesigns: designs, getDesignDraft: async () => null }));
  renderApp({ ...platform, local: { ...platform.local!, engine } });
  await waitFor(() => expect(designs).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
  expect(await screen.findByRole('heading', { name: 'Task Monki keeps stopping on this computer' })).toBeTruthy();
  expect(designs).toHaveBeenCalledOnce();
  act(() => {
    status = { state: 'ready' };
    for (const listener of heard) listener();
  });
  await waitFor(() => expect(designs).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('textbox', { name: 'New Design' })).not.toBeNull();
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
  let agents: (catalog: unknown) => void = () => undefined;
  let tasks: unknown[] = [];
  const createTask = vi.fn(async () => {
    tasks = [created];
    return created;
  });
  const settings = { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id, defaultRuntimeId: 'codex', defaultModel: 'test-model' };
  const host = localHost({
    // The agents answer once the task is written: only creating it waits for them.
    getAgentRuntimeCatalog: () => new Promise((resolve) => { agents = resolve; }),
    getAppSettings: async () => settings,
    updateAppSettings: async (patch: object) => ({ ...settings, ...patch }),
    getBoardSnapshot: async () => ({ ...board, tasks }),
    createTask,
    getTaskDetail: vi.fn(async () => ({ ...page, detail: { ...page.detail, task: created, chats: [mainChat(created)], worktrees: [] } })),
    getPreviewRecipeGeneration: async () => ({ taskId: created.id, status: 'EMPTY' })
  });
  renderApp(localTestPlatform(host));
  const newTask = await screen.findByRole('button', { name: 'New task' });
  await waitFor(() => expect(waits(newTask)).toBe(false));
  fireEvent.click(newTask);
  fireEvent.click(await screen.findByRole('button', { name: 'named automatically' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: created.title } });
  fireEvent.change(screen.getByRole('textbox', { name: /description|prompt/iu }), { target: { value: 'Tidy them.' } });
  const create = await screen.findByRole('button', { name: 'Create task in billing' });
  expect(waits(create)).toBe(true);
  expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Loading models…');
  await act(async () => agents({ runtimes: [runtime], models: [model], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }));
  await waitFor(() => expect(waits(create)).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Tidy them.', agentSettings: expect.objectContaining({ model: 'test-model' }) })));
  await waitFor(() => expect(host.ops.getTaskDetail).toHaveBeenCalled());

  // The page stays: its title, and Back to the lists.
  expect(await screen.findByRole('heading', { name: created.title })).toBeTruthy();
  await nextFrame();
  expect(screen.getByRole('heading', { name: created.title })).toBeTruthy();
  expect(waits(screen.getByRole('button', { name: 'Back' }))).toBe(false);
});

it('makes the worktree on the chosen base before the first message, and sends none where that failed', async () => {
  const created = makeTaskRecord({ id: 'task-new', title: 'Tidy the receipts', repositoryId: repository.id, workflowPhase: 'READY' });
  const release = { refName: 'refs/heads/release', displayName: 'release', sha: 'b'.repeat(40), current: false };
  const model = {
    id: 'codex:test-model', runtimeId: 'codex', model: 'test-model', displayName: 'Test model', hidden: false, isDefault: true,
    supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text']
  };
  const runtime = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'), capabilities: codexCapabilities() }, models: [model], refreshedAt: TEST_NOW };
  const settings = { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id, defaultRuntimeId: 'codex', defaultModel: 'test-model' };
  const steps: string[] = [];
  let prepared = () => Promise.resolve<object>({ outcome: 'PREPARED' });
  const host = localHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [runtime], models: [model], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW }),
    getAppSettings: async () => settings, updateAppSettings: async (patch: object) => ({ ...settings, ...patch }),
    inspectDesignRepository: async () => ({ repository, bases: [{ refName: 'refs/heads/main', displayName: 'main', sha: 'a'.repeat(40), current: true }, release] }),
    createTask: async () => { steps.push('create'); return created; },
    prepareWorktree: async (input: { baseRef: string }) => { steps.push(`prepare ${input.baseRef}`); return prepared(); },
    sendChatMessage: async () => { steps.push('send'); return {}; },
    getTaskDetail: vi.fn(async () => ({ ...page, detail: { ...page.detail, task: created, chats: [mainChat(created)], worktrees: [] } })),
    getPreviewRecipeGeneration: async () => ({ taskId: created.id, status: 'EMPTY' })
  });
  renderApp(localTestPlatform(host));
  const start = async () => {
    const newTask = await screen.findByRole('button', { name: 'New task' });
    await waitFor(() => expect(waits(newTask)).toBe(false));
    fireEvent.click(newTask);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Description' }), { target: { value: 'Tidy them.' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Base branch: main' }));
    fireEvent.click(await screen.findByRole('option', { name: /^release/u }));
    const button = await screen.findByRole('button', { name: 'Start work in billing' });
    await waitFor(() => expect(waits(button)).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New task' })).toBeNull());
  };
  await start();
  await waitFor(() => expect(steps).toEqual(['create', 'prepare refs/heads/release', 'send']));
  // The work never starts from another base than the chosen one.
  steps.length = 0;
  prepared = () => Promise.reject(new Error('disk full'));
  // The page of the made task shows, and New task stands on the page of the tasks.
  fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
  await start();
  expect(await screen.findByText('disk full')).toBeTruthy();
  expect(steps).toEqual(['create', 'prepare refs/heads/release']);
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
  await waitFor(() => expect(waits(newTask)).toBe(false));
  fireEvent.click(newTask);
  fireEvent.click(await screen.findByRole('button', { name: 'named automatically' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Tidy the receipts' } });
  fireEvent.change(screen.getByRole('textbox', { name: /description|prompt/iu }), { target: { value: 'Tidy them.' } });
  const create = await screen.findByRole('button', { name: 'Create task in billing' }) as HTMLButtonElement;
  const model = await screen.findByRole('button', { name: /^Model: Codex/u });
  expect(waits(create)).toBe(true);
  expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Codex is off');

  fireEvent.click(model);
  fireEvent.click(screen.getByRole('option', { name: 'Sonnet in Claude' }));
  await waitFor(() => expect(waits(create)).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
  expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ agentSettings: expect.objectContaining({ runtimeId: claude.id }) }));
});

it('says in the Inbox that nothing waits', async () => {
  renderApp(localTestPlatform(localHost({ getBoardSnapshot: async () => ({ ...board, tasks: [] }) })));
  fireEvent.click(await screen.findByRole('button', { name: 'Inbox' }));
  expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();
});

it('does its steps from Find: a page, a part of Settings and the theme, and opens a task on its own page', async () => {
  const updateAppSettings = vi.fn(async (change: object) => ({ ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true, selectedRepositoryId: repository.id, ...change }));
  const found = { taskId: task.id, chatId: task.id, title: task.title, repositoryId: repository.id, kind: 'TASK', state: 'QUIET', unread: false, answered: true, at: TEST_NOW, sides: [] };
  const platform = localTestPlatform(localHost({ updateAppSettings, listChats: async () => [found] }));
  renderApp(platform);
  await screen.findByRole('button', { name: `Open ${task.title}` });
  const find = async (name: string) => {
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Find' })).findByRole('option', { name }));
  };
  await find('Models');
  expect(await screen.findByRole('heading', { name: 'Models' })).toBeTruthy();
  await find('Inbox');
  expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeTruthy();
  await find('Light');
  await waitFor(() => expect(updateAppSettings).toHaveBeenCalledWith({ theme: 'light' }));
  fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
  fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Find' })).findByText(task.title));
  expect(await screen.findByRole('tab', { name: 'Overview', selected: true })).toBeTruthy();
});
