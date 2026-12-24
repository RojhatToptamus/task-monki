import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { RepositorySetupRecord } from '../../../shared/repositorySetup';
import type { HubClient } from '../../api/hubClient';
import { RepositorySetupSheet } from './RepositorySetupSheet';

const repository = { id: 'github:12' as const, owner: 'acme', name: 'coupons' };
const record = (names: string[]): RepositorySetupRecord => ({
  script: 'npm ci\n', environment: [], secrets: names.map((name) => ({ name, updatedAt: '2020-01-15T10:00:00.000Z' }))
});

// Catches a value typed in the clear, Enter in the secret's entry saving the setup's form in its
// place, a Remove that takes a write-only value without asking, and secret controls a member sees.
it('sets a secret from a masked value apart from the setup\'s Save, removes one only once asked, and shows members its name alone', async () => {
  let kept = record(['API_KEY']);
  const client = {
    repositorySetup: vi.fn(async () => kept),
    saveRepositorySetup: vi.fn(async () => kept),
    setRepositorySecret: vi.fn(async (_organizationId: string, _repositoryId: string, secret: { name: string; value: string }) => {
      kept = record([...kept.secrets.map((entry) => entry.name), secret.name].sort());
      return kept;
    }),
    removeRepositorySecret: vi.fn(async (_organizationId: string, _repositoryId: string, name: string) => {
      kept = record(kept.secrets.map((entry) => entry.name).filter((entry) => entry !== name));
      return kept;
    })
  };
  const view = render(<RepositorySetupSheet client={client as unknown as HubClient} organizationId="org_acme" repository={repository} canEdit onClose={vi.fn()} />);
  const secrets = await screen.findByRole('group', { name: 'Secrets' });
  expect(within(secrets).getByText('API_KEY')).toBeTruthy();

  fireEvent.click(within(secrets).getByRole('button', { name: 'Add secret' }));
  fireEvent.change(within(secrets).getByRole('textbox', { name: 'New secret name' }), { target: { value: 'NPM_TOKEN' } });
  const value = within(secrets).getByLabelText('NPM_TOKEN value') as HTMLInputElement;
  expect(value.type).toBe('password');
  fireEvent.change(value, { target: { value: 'SYNTHETIC_value' } });
  fireEvent.keyDown(value, { key: 'Enter' });
  await waitFor(() => expect(client.setRepositorySecret).toHaveBeenCalledWith('org_acme', 'github:12', { name: 'NPM_TOKEN', value: 'SYNTHETIC_value' }));
  expect(client.saveRepositorySetup).not.toHaveBeenCalled();
  await waitFor(() => expect(within(secrets).getByText('NPM_TOKEN')).toBeTruthy());
  expect(view.container.innerHTML).not.toContain('SYNTHETIC_value');

  fireEvent.click(within(secrets).getByRole('button', { name: 'Remove API_KEY' }));
  expect(client.removeRepositorySecret).not.toHaveBeenCalled();
  fireEvent.click(within(secrets).getByRole('button', { name: 'Remove secret' }));
  await waitFor(() => expect(client.removeRepositorySecret).toHaveBeenCalledWith('org_acme', 'github:12', 'API_KEY'));
  await waitFor(() => expect(within(secrets).queryByText('API_KEY')).toBeNull());
  view.unmount();

  render(<RepositorySetupSheet client={client as unknown as HubClient} organizationId="org_acme" repository={repository} canEdit={false} onClose={vi.fn()} />);
  const names = await screen.findByRole('definition');
  expect(screen.getByText('NPM_TOKEN')).toBeTruthy();
  expect(names.textContent).toMatch(/^Set on /u);
  expect(screen.queryByRole('button', { name: /secret|Replace|Remove/u })).toBeNull();
});
