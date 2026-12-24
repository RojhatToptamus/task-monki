import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { LOCAL_FACTS, type HostFacts, type HostClient } from '../renderer/api/hostClient';
import type { HubClient } from '../renderer/api/hubClient';
import { hostStores } from '../renderer/api/platform/hostStore';
import { noHubAccount } from '../renderer/api/platform/hubAccounts';
import type { HubAccount, Platform } from '../renderer/api/platform/platform';
import type { TeamHubStatus } from '../shared/teamHub';
import { App } from '../renderer/ui/App';
import { AppProviders } from '../renderer/ui/AppProviders';
import { HostContext } from '../renderer/ui/hostContext';
import type { AppUpdateEvent } from '../shared/contracts';
import { OPERATION_NAMES, SHELL_OPERATIONS, type RendererOperations } from '../shared/host/operations';

/** A host for a mounted test: the operations it calls, and events the test sends. */
export interface TestHost extends HostClient {
  emit(event: AppUpdateEvent): void;
}

/** Stubs for the operations a test calls; each is checked only for being a function, as a mock may be. */
export type OperationStubs = { [K in keyof RendererOperations]?: (...args: never[]) => unknown };

/** A runner as its hub's directory describes it, online, for a page that reads a runner task. */
export function runnerFacts(overrides: Partial<HostFacts> = {}): HostFacts {
  return { kind: 'runner', hostId: 'linux-runner', name: 'linux-runner', presence: { state: 'ONLINE', lastSeenAt: null }, previewApproval: 'NONE', ...overrides };
}

/** This computer's host by default; with `facts`, another, such as a runner (`runnerFacts`). */
export function testHost(ops: OperationStubs, overrides: Partial<Pick<HostClient, 'native' | 'previewSecrets' | 'facts'>> = {}): TestHost {
  const listeners = new Set<(event: AppUpdateEvent) => void>();
  return {
    facts: overrides.facts ?? LOCAL_FACTS,
    ops: ops as unknown as RendererOperations,
    native: overrides.native ?? { chooseRepositoryFolder: async () => undefined, readClipboardImage: async () => undefined },
    previewSecrets: overrides.previewSecrets ?? false,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => () => undefined,
    emit(event) {
      for (const listener of listeners) listener(event);
    }
  };
}

/** Every operation a renderer may call as a mock that fails until a test stubs it, for `vi.spyOn`. */
export function mockOperations(): RendererOperations {
  return Object.fromEntries(
    OPERATION_NAMES.filter((op) => !Object.hasOwn(SHELL_OPERATIONS, op))
      .map((op) => [op, vi.fn(async () => { throw new Error(`The test did not stub ${op}.`); })])
  ) as unknown as RendererOperations;
}

/** `render` with the page's host provided: what a test file uses in place of Testing Library's. */
export function renderWithHost(host: HostClient): (ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) => ReturnType<typeof render> {
  const wrapper = ({ children }: { children: ReactNode }) => <HostContext.Provider value={host}>{children}</HostContext.Provider>;
  return (ui, options) => render(ui, { ...options, wrapper });
}

/** Static markup of `ui` as it renders on a task's or a workspace's page: under its host, This computer's by default. */
export function staticMarkupWithHost(ui: ReactElement, host: HostClient = testHost({})): string {
  return renderToStaticMarkup(<HostContext.Provider value={host}>{ui}</HostContext.Provider>);
}

/**
 * The desktop's platform around a test host as This computer: its saved views and appearance
 * through that host, no team unless `overrides` gives one, and no window or canvas.
 */
export function localTestPlatform(host: HostClient, overrides: Partial<Platform> = {}): Platform {
  const stores = hostStores(host);
  return {
    local: { host: stores.host },
    hub: noHubAccount(),
    native: {},
    views: stores.views,
    preferences: stores.preferences,
    ...overrides
  };
}

/** The app as `main.tsx` mounts it, on `platform`. */
export function renderApp(platform: Platform, options?: Omit<RenderOptions, 'wrapper'>): ReturnType<typeof render> {
  return render(<AppProviders><App platform={platform} /></AppProviders>, options);
}

/**
 * An account with the team's hub that stands where `status` says, with the hub's `client` while
 * signed in; one that signs in itself, as the desktop's does.
 */
export function testHubAccount(status: TeamHubStatus, client?: HubClient): HubAccount {
  const state = { status, ...(client ? { client } : {}) };
  return {
    state: () => state,
    subscribe: () => () => undefined,
    signIn: vi.fn(async () => undefined),
    openSignInPage: vi.fn(async () => undefined),
    cancelSignIn: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    onSignedOut: vi.fn(),
    openHubPage: vi.fn(async () => undefined),
    openPreview: { kind: 'window' }
  };
}
