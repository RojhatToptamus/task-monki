import { screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { localTestPlatform, mockOperations, renderApp, testHost } from '../../../testSupport/hostTestKit';

// The workspace's own chunk does not arrive, as when a build's file is missing.
vi.mock('./LocalWorkspaceRoot', () => {
  throw new Error('Failed to fetch dynamically imported module: LocalWorkspaceRoot.js');
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

it('says This computer\'s part did not load, in place of its parts, and keeps the frame', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  renderApp(localTestPlatform(testHost(mockOperations())));
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByRole('heading', { name: 'Task Monki could not load on this computer' })).toBeTruthy();
  expect(within(alert).getByRole('button', { name: 'Reload' })).toBeTruthy();
  expect(screen.getByRole('navigation', { name: 'Primary' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
});
