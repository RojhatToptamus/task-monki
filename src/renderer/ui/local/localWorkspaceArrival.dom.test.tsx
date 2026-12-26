import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, TASK_STORE_SCHEMA_VERSION } from '../../../shared/contracts';
import { localTestPlatform, renderApp, testHost } from '../../../testSupport/hostTestKit';

// The workspace's own chunk arrives when the test lets it, as it does from disk on the desktop.
const arrival = vi.hoisted(() => {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { gate, open: () => open() };
});
vi.mock('./LocalWorkspaceRoot', async (original) => {
  await arrival.gate;
  return original();
});

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

it('keeps the frame and opens Designs asked for, ready to write in, as This computer\'s workspace arrives', async () => {
  const host = testHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: '2026-10-31T00:00:00.000Z' }),
    getAppSettings: async () => DEFAULT_TASK_MANAGER_APP_SETTINGS,
    getExternalToolStatus: async () => ({ tools: {}, refreshedAt: '2026-10-31T00:00:00.000Z' }),
    getBoardSnapshot: async () => ({ schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [], boards: [], tasks: [], interactionRequests: [] }),
    listDesigns: vi.fn(async () => []),
    getDesignDraft: async () => null
  });
  renderApp(localTestPlatform(host));

  // Before it arrives, the rail already offers This computer's pages; the person asks for Designs.
  const designs = screen.getByRole('button', { name: 'Designs' });
  fireEvent.click(designs);
  designs.focus();
  await act(async () => { arrival.open(); });

  // Designs opens as the rail's Designs opens it, in the same frame, and an empty one takes the focus into its field.
  await waitFor(() => expect(host.ops.listDesigns).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('button', { name: 'Designs' })).toBe(designs);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New Design' })));
});
