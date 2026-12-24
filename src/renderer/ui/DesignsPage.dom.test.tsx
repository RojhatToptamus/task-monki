import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TASK_STORE_SCHEMA_VERSION, type DesignDetailSnapshot } from '../../shared/contracts';
import { DEFAULT_PERSON_APPEARANCE } from '../../shared/personPreferences';
import { TEST_NOW } from '../../testSupport/rendererRecords';
import type { HubCallAnswer, HubCallBody } from '../../shared/host/clientLink';
import { carriesCommandId, HOST_OPERATIONS, type RemoteOperationName } from '../../shared/host/operations';
import type { HubClient, HubSignal, TeamMember, TeamRunner, TeamTask } from '../api/hubClient';
import type { Platform } from '../api/platform/platform';
import { renderApp, testHubAccount } from '../../testSupport/hostTestKit';

/** Runners' Designs, by the ids the hub gives them. */
const DESIGN_R = '3b2f6c1e-8d4a-4f6b-9c2e-1a7d5e9f0b31';
const DESIGN_S = '7c9e2a4d-1f3b-4e8a-a6d2-5b0c8e1f4a72';

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
  // A wide window: the Design shows its conversation and its canvas side by side.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, width: 1_600, height: 900, top: 0, left: 0, right: 1_600, bottom: 900, toJSON: () => ({})
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const PREVIEW_ORIGIN = 'https://pqrstuvwxyzabcdefghijklmn.previews.example';
const sam = { personId: 'usr_sam', displayName: 'Sam' };
const dana = { personId: 'usr_dana', displayName: 'Dana Reyes' };
const runner: TeamRunner = {
  hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', mayCreate: true, state: 'ONLINE', lastSeenAt: null, previewApproval: 'NONE'
};
const designEntry = (taskId: string, title: string, driver = sam): TeamTask => ({
  taskId, kind: 'DESIGN', organizationId: 'org_acme', title, workflowPhase: 'READY', createdBy: sam, driver,
  leaseVersion: 1, receivedSequence: 0, requests: { waiting: 0, toCheck: 0 }, attention: null, deletion: null, preview: { state: 'SERVING' },
  host: { hostId: runner.hostId, name: runner.name, state: 'ONLINE', lastSeenAt: null }
});
const member = (canDrive: boolean, repositoryRead = true): TeamMember => ({
  user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' },
  memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role: 'member', canDrive, repositoryRead }],
  invitations: []
});

/** A runner's Design as `getDesign` answers it through the hub, at its published first revision. */
function designDetail(id: string, title: string, generationId = 'generation-1'): DesignDetailSnapshot {
  return {
    schemaVersion: TASK_STORE_SCHEMA_VERSION,
    design: { id, title, runtimeId: 'acp-opencode', status: 'READY', updatedAt: '2026-11-01T10:00:00.000Z' },
    task: { id, kind: 'DESIGN', title, runtimeId: 'acp-opencode', agentSettings: { model: 'runner-model' }, workflowPhase: 'READY' } as DesignDetailSnapshot['task'],
    repository: { id: 'repo-1', kind: 'FOLDER' } as DesignDetailSnapshot['repository'],
    turns: [], references: [], attachments: [], projectFiles: [], projectFilesTruncated: false, revisions: [], readyContext: [],
    conversation: [], interactions: [], sessions: [], items: [],
    canvas: { state: 'READY', target: { generationId, routeId: 'app', revision: `${generationId}:published` } },
    actions: { canRefine: true, queuedTurnCount: 0, canStop: false, canRestart: true, canRestore: true, canDuplicate: true, canArchive: true, canDelete: true }
  } as DesignDetailSnapshot;
}

/**
 * A runner's repository Design whose first turn waits for its application, as `getDesign` answers
 * it: the runner read the applications its `preview.yaml` declares, and `chosen` says one was chosen.
 */
function designAwaitingSetup(id: string, chosen: boolean): DesignDetailSnapshot {
  const detail = designDetail(id, 'Coupons');
  const at = '2026-11-01T10:00:00.000Z';
  return {
    ...detail,
    task: { ...detail.task, workflowPhase: 'IN_PROGRESS', ...(chosen ? { designPreviewTarget: { routeId: 'app', entryPath: '/coupons' } } : {}) },
    currentWorktree: {
      id: 'worktree-1', taskId: id, iterationId: 'iteration-1', repositoryId: 'repo-1', ownership: 'MANAGED', worktreePath: '/runner/work/coupons',
      branchName: 'design/coupons', baseRef: 'main', baseSha: 'abcdef1234567890', status: 'PRESENT', createdAt: at, updatedAt: at
    } as DesignDetailSnapshot['currentWorktree'],
    turns: [{ id: 'turn-1', designId: id, clientMessageId: 'message-1', order: 1, messageSource: 'TASK_PROMPT', referenceIds: [], createdAt: at }],
    canvas: { state: 'EMPTY' } as DesignDetailSnapshot['canvas'],
    repositorySetup: {
      description: { spec: { type: 'command' } } as NonNullable<DesignDetailSnapshot['repositorySetup']>['description'],
      ...(chosen ? {} : { blocker: 'Select the application to design.' })
    }
  } as DesignDetailSnapshot;
}

/** The hub of a team with one runner, whose Designs the directory lists; Sam signed in. */
function hub(input: { designs: TeamTask[]; canDrive?: boolean; repositoryRead?: boolean; generation?: () => string; detail?: (designId: string) => DesignDetailSnapshot }) {
  let listener: (signal: HubSignal) => void = () => undefined;
  const events = { watch: vi.fn(), unwatch: vi.fn(), close: vi.fn(), takeWheel: vi.fn(async () => ({})) };
  const call = vi.fn(async (_hostId: string, op: RemoteOperationName, body: HubCallBody): Promise<HubCallAnswer> => {
    const designId = (body.input as { designId?: string }).designId!;
    if (op === 'getDesign') return { value: input.detail?.(designId) ?? designDetail(designId, input.designs.find((entry) => entry.taskId === designId)!.title, input.generation?.()) };
    if (op === 'getDesignDraft') return { value: null };
    if (carriesCommandId(HOST_OPERATIONS[op])) return { outcome: { commandId: body.commandId!, taskId: designId, status: 'APPLIED' } };
    throw new Error(`The test hub does not answer ${op}.`);
  });
  const client = {
    me: vi.fn(async () => member(input.canDrive ?? true, input.repositoryRead ?? true)),
    tasks: vi.fn(async () => [...input.designs]),
    runners: vi.fn(async () => [runner]),
    // The team's GitHub installation covers one repository Sam reaches.
    teamRepositories: vi.fn(async () => ({ repositories: [{ id: 'github:4242', owner: 'acme', name: 'web-app', canPush: true }] })),
    connect: vi.fn((next: (signal: HubSignal) => void) => {
      listener = next;
      return events;
    }),
    call,
    openPreview: vi.fn(async (_taskId: string, _canvas?: { revision: string }) => ({ origin: PREVIEW_ORIGIN, url: `${PREVIEW_ORIGIN}/__tm/enter?ticket=one` })),
    kept: vi.fn(async () => []),
    requests: vi.fn(async () => ({ requests: [], others: 0, driving: false })),
    team: vi.fn(async (organizationId: string) => ({ organizationId, organizationName: 'Acme team', role: 'member', members: [], invitations: [], runners: [] })),
    devices: vi.fn(async () => []),
    preferences: vi.fn(async () => ({ appearance: DEFAULT_PERSON_APPEARANCE, views: [], revision: 0 }))
  };
  return { client, call, events, signal: (signal: HubSignal) => listener(signal) };
}

/** The browser's platform as a hub serves the app, loaded for one runner's Design (`/app/?design=<id>`). */
function browser(client: unknown, designId?: string) {
  const openExternal = vi.fn();
  const load = vi.fn();
  const platform: Platform = {
    hub: testHubAccount({ hubUrl: 'https://hub.example', state: 'SIGNED_IN' }, client as HubClient),
    native: { openExternal },
    designFrames: { ...(designId ? { designId } : {}), load }
  };
  return { platform, openExternal, load };
}

const linkMessage = (url: string) => ({ type: 'task-monki-design-link', url });

it('frames the runner\'s Design the page was loaded for, a new frame for each revision, takes a link only from its frame, and opens it once approved', async () => {
  let generation = 'generation-1';
  const { client, signal } = hub({ designs: [designEntry(DESIGN_R, 'Quiet portfolio')], generation: () => generation });
  const { platform, openExternal } = browser(client, DESIGN_R);
  renderApp(platform);

  const frame = await screen.findByTitle('Quiet portfolio preview') as HTMLIFrameElement;
  // Scripts, its own origin's storage and forms; no popups, top navigation, downloads, modals or permissions.
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
  expect(frame.getAttribute('allow')).toBe('');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('src')).toBe(`${PREVIEW_ORIGIN}/__tm/enter?ticket=one`);
  // A fresh entry for the revision the canvas shows.
  expect(client.openPreview).toHaveBeenCalledWith(DESIGN_R, { revision: 'generation-1:published' });
  // Listed with the runner it lives on.
  expect(within(screen.getByRole('navigation', { name: 'Recent Designs' })).getByText('linux-runner')).toBeTruthy();

  const post = (data: unknown, origin: string, source: MessageEventSource | null) =>
    act(() => window.dispatchEvent(new MessageEvent('message', { data, origin, source })));
  // From another window, from another origin, or not https: no request.
  post(linkMessage('https://example.com/pricing'), PREVIEW_ORIGIN, window);
  post(linkMessage('https://example.com/pricing'), 'https://other.previews.example', frame.contentWindow);
  post(linkMessage('http://example.com/pricing'), PREVIEW_ORIGIN, frame.contentWindow);
  post(linkMessage('https://user:secret@example.com/'), PREVIEW_ORIGIN, frame.contentWindow);
  expect(screen.queryByRole('dialog')).toBeNull();

  post(linkMessage('https://example.com/pricing'), PREVIEW_ORIGIN, frame.contentWindow);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/example\.com/u)).toBeTruthy();
  expect(openExternal).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Open site' }));
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('https://example.com/pricing'));

  // Neither the dialog over it nor reading the Design again frames it anew: one entry for its revision.
  expect(screen.getByTitle('Quiet portfolio preview')).toBe(frame);
  expect(client.openPreview).toHaveBeenCalledTimes(1);
  // The runner switched revision and said so: a new frame, entered afresh for that revision.
  client.openPreview.mockResolvedValueOnce({ origin: PREVIEW_ORIGIN, url: `${PREVIEW_ORIGIN}/__tm/enter?ticket=two` });
  generation = 'generation-2';
  act(() => signal({ kind: 'task', taskId: DESIGN_R, eventType: 'design.updated' }));
  await waitFor(() => expect(client.openPreview).toHaveBeenLastCalledWith(DESIGN_R, { revision: 'generation-2:published' }));
  await waitFor(() => expect(screen.getByTitle('Quiet portfolio preview').getAttribute('src')).toBe(`${PREVIEW_ORIGIN}/__tm/enter?ticket=two`));
  expect(screen.getByTitle('Quiet portfolio preview')).not.toBe(frame);
});

// A runner's operator sets up and approves the Design's preview, so the page offers no Preview setup there.
it('lets the driver of a runner\'s Design choose its application and start it through the hub, without This computer\'s preview setup', async () => {
  let chosen = false;
  const { client, call } = hub({ designs: [designEntry(DESIGN_R, 'Coupons')], detail: (designId) => designAwaitingSetup(designId, chosen) });
  renderApp(browser(client, DESIGN_R).platform);

  const start = await screen.findByRole('button', { name: 'Start Design' }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  expect(screen.getByText('Select the application to design.')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Entry path' }), { target: { value: '/coupons' } });
  chosen = true;
  fireEvent.click(screen.getByRole('button', { name: 'Select application' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith(runner.hostId, 'updateDesignPreviewTarget', expect.objectContaining({
    input: { designId: DESIGN_R, target: { routeId: 'app', entryPath: '/coupons' } }
  }), undefined));

  await waitFor(() => expect((screen.getByRole('button', { name: 'Start Design' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start Design' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith(runner.hostId, 'startDesign', expect.objectContaining({ input: { designId: DESIGN_R } }), undefined));
  // Neither the runner's preview of the Design nor a workspace of the person's own is asked for.
  expect(call.mock.calls.map(([, op]) => op).filter((op) => /Preview(?!Target)/u.test(op))).toEqual([]);
  expect(screen.queryByRole('button', { name: 'Open workspace' })).toBeNull();
});

it('loads the page for the runner\'s Design it shows when the page was not loaded for one, and asks the hub for no entry', async () => {
  const { client, call } = hub({ designs: [designEntry(DESIGN_R, 'Quiet portfolio'), designEntry(DESIGN_S, 'Store front')] });
  const { platform, load } = browser(client);
  renderApp(platform);
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }));

  // The hub's policy for `/app/` names no Design's preview origin: the page loads for the Design it shows.
  await waitFor(() => expect(load).toHaveBeenCalledWith(DESIGN_R));
  expect(load).toHaveBeenCalledOnce();
  expect(screen.queryByTitle('Quiet portfolio preview')).toBeNull();
  expect(client.openPreview).not.toHaveBeenCalled();
  expect(call.mock.calls.map(([, op]) => op)).not.toContain('getDesign');
});

it('reads a runner\'s Design another person drives, with its driver\'s steps and draft withheld, and loads the page to frame another', async () => {
  const { client, call, events, signal } = hub({ designs: [designEntry(DESIGN_R, 'Quiet portfolio', dana), designEntry(DESIGN_S, 'Store front', dana)] });
  const { platform, load } = browser(client, DESIGN_R);
  renderApp(platform);

  expect(await screen.findByText('Dana Reyes drives this Design.')).toBeTruthy();
  expect(call.mock.calls.map(([, op]) => op)).not.toContain('getDesignDraft');
  expect(screen.queryByRole('menuitem', { name: 'Rename…' })).toBeNull();
  // Sam may drive there: the wheel is offered, and taken at the lease the directory lists.
  act(() => signal({ kind: 'connected' } as HubSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Take the wheel' }));
  await waitFor(() => expect(events.takeWheel).toHaveBeenCalledWith(DESIGN_R, 1));

  // The hub's policy lets the page frame only the Design it was loaded for: another loads the page.
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Recent Designs' })).getByRole('button', { name: /Store front/u }));
  expect(load).toHaveBeenCalledWith(DESIGN_S);
});

it('asks a runner nothing of a Design for a member who does not read its repository', async () => {
  const { client, call } = hub({ designs: [designEntry(DESIGN_R, 'Quiet portfolio', dana)], canDrive: false, repositoryRead: false });
  renderApp(browser(client, DESIGN_R).platform);
  expect(await screen.findByText('Reading this Design needs repository read in its team.')).toBeTruthy();
  expect(call).not.toHaveBeenCalled();
  expect(client.openPreview).not.toHaveBeenCalled();
});

it('creates a Design on a runner in one of its team\'s repositories, under an id the hub reserves', async () => {
  const designs: TeamTask[] = [];
  const { client, call } = hub({ designs });
  const { platform, load } = browser(client);
  renderApp(platform);
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }));

  expect(await screen.findByRole('heading', { name: 'New Design' })).toBeTruthy();
  // No runtime, model or base to choose: the runner's.
  expect(screen.queryByRole('combobox', { name: /model/iu })).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), { target: { value: 'A calm pricing page.' } });
  // Its repository is a chip in the composer: the team's first, which the hub's list names.
  expect(await screen.findByRole('button', { name: 'Repository: web-app' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith('host_1', 'createDesign', expect.objectContaining({
    input: { designId: expect.stringMatching(/^[0-9a-f-]{36}$/u), repositoryId: 'github:4242', repositoryName: 'acme/web-app', brief: 'A calm pricing page.' }
  }), undefined));
  // It opens at once, though the directory read before it was made does not list it: the page loads for it.
  const { designId } = (call.mock.calls.find(([, op]) => op === 'createDesign')![2].input as { designId: string });
  await waitFor(() => expect(load).toHaveBeenCalledWith(designId));
});

it('keeps New Design and says so when the runner refuses the Design the hub had reserved a place for', async () => {
  const designs: TeamTask[] = [];
  const { client, call, signal } = hub({ designs });
  const read = hub({ designs: [] }).call;
  call.mockImplementation(async (hostId: string, op: RemoteOperationName, body: HubCallBody): Promise<HubCallAnswer> => {
    if (op !== 'createDesign') return read(hostId, op, body);
    const { designId } = body.input as { designId: string };
    // The directory lists the reserved Design while the runner takes it, then not once it refused.
    designs.push(designEntry(designId, 'A calm pricing page.'));
    act(() => signal({ kind: 'directory' }));
    await waitFor(() => expect(client.tasks.mock.results.length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    designs.length = 0;
    return { outcome: { commandId: body.commandId!, taskId: designId, status: 'REJECTED', reason: 'CONFLICT' } };
  });
  const { platform, load } = browser(client);
  renderApp(platform);
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Brief' }), { target: { value: 'A calm pricing page.' } });
  await waitFor(() => expect((screen.getByRole('button', { name: 'Create Design' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

  expect(await screen.findByText('The runner did not apply that.')).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'Brief' }) as HTMLTextAreaElement).value).toBe('A calm pricing page.');
  expect(load).not.toHaveBeenCalled();
});

it('says a revoked runner\'s Design cannot continue, without reading it, and archives it at the hub', async () => {
  const revoked: TeamTask = { ...designEntry(DESIGN_R, 'Quiet portfolio'), host: {
    hostId: runner.hostId, name: runner.name, state: 'OFFLINE', offline: 'REVOKED', lastSeenAt: TEST_NOW, revokedAt: TEST_NOW
  } };
  const { client, call } = hub({ designs: [revoked] });
  const archiveTask = vi.fn(async () => ({ ...revoked, workflowPhase: 'ARCHIVED' as const }));
  Object.assign(client, { archiveTask });
  renderApp(browser(client, DESIGN_R).platform);

  const state = within((await screen.findByText('This Design cannot continue')).parentElement!);
  expect(within(screen.getByRole('navigation', { name: 'Recent Designs' })).getByText('Runner removed')).toBeTruthy();
  expect(screen.queryByText('Could not load this Design')).toBeNull();
  expect(call.mock.calls.filter(([hostId, op]) => hostId === runner.hostId && op === 'getDesign')).toEqual([]);
  fireEvent.click(state.getByRole('button', { name: 'Archive' }));
  await waitFor(() => expect(archiveTask).toHaveBeenCalledWith(DESIGN_R));
});
