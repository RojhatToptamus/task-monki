import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { LocalWorktreeSetup, Repository } from '../../shared/contracts';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { RepositorySettings } from './RepositorySettings';

const nothing = async () => undefined;
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

function show(ignored: string[], worktreeSetup?: LocalWorktreeSetup) {
  const repository = { id: 'repository-1', kind: 'FOLDER', name: 'storefront', path: '/code/storefront', status: 'AVAILABLE', remotes: [], ...(worktreeSetup ? { worktreeSetup } : {}) } as unknown as Repository;
  const saveWorktreeSetup = vi.fn(async () => repository);
  renderWithHost(testHost({ listSetupFiles: async () => ignored, saveWorktreeSetup }))(
    <RepositorySettings name="This computer" repositories={[repository]} taskCounts={new Map()} addingRepository={false} revealLabel="Reveal" onAddRepository={nothing}
      onRefreshRepository={nothing} onReconnectRepository={nothing} onDisconnectRepository={nothing} onRevealRepository={nothing} />
  );
  fireEvent.click(screen.getByRole('button', { name: /^storefront/u }));
  return saveWorktreeSetup;
}

it('saves the files that the person picks from those that Git ignores, and the command', async () => {
  const save = show(['.env', 'apps/web/.env.local'], { files: ['.env'], command: '' });
  expect(screen.getByText('1 file')).toBeTruthy();
  await click('Edit setup');
  await click('Add file');
  // One that is in the list already is not offered again.
  expect(within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual(['apps/web/.env.local']);
  fireEvent.click(screen.getByRole('option', { name: 'apps/web/.env.local' }));
  await click('Remove .env');
  fireEvent.change(screen.getByRole('textbox', { name: 'Command' }), { target: { value: 'npm ci' } });
  await click('Save');
  expect(save).toHaveBeenCalledExactlyOnceWith({ repositoryId: 'repository-1', files: ['apps/web/.env.local'], command: 'npm ci' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('says that a folder has no file to copy', async () => {
  show([]);
  await click('Add setup');
  await click('Add file');
  expect(screen.getByText('Git ignores no file here')).toBeTruthy();
});
