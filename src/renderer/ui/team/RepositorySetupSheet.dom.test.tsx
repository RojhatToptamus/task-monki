import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RepositorySetupRecord } from '../../../shared/repositorySetup';
import type { HubClient } from '../../api/hubClient';
import { RepositorySetupSheet } from './RepositorySetupSheet';

const saved: RepositorySetupRecord = {
  script: 'npm ci', environment: [{ name: 'REGION', value: 'eu' }], secrets: [{ name: 'API_TOKEN', updatedAt: '2026-11-23T10:00:00.000Z' }]
};

function open(canEdit: boolean, client: Partial<Record<keyof HubClient, unknown>> = {}) {
  const onClose = vi.fn();
  render(<RepositorySetupSheet client={{ repositorySetup: async () => saved, ...client } as unknown as HubClient} organizationId="team"
    repository={{ id: 'github:1' as never, owner: 'acme', name: 'storefront' } as never} canEdit={canEdit} onClose={onClose} />);
  return { onClose, dialog: screen.getByRole('dialog', { name: 'Setup for storefront' }) };
}

describe('Setup of a team repository', () => {
  it('sets a secret on Enter by itself, and saves the script and the variables only with Save', async () => {
    const saveRepositorySetup = vi.fn(async () => saved);
    const setRepositorySecret = vi.fn(async () => ({ ...saved, secrets: [...saved.secrets, { name: 'DATABASE_URL', updatedAt: '2026-12-01T10:00:00.000Z' }] }));
    const { onClose, dialog } = open(true, { saveRepositorySetup, setRepositorySecret });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Script' }), { target: { value: 'npm ci && npm run build' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add secret' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New secret name' }), { target: { value: 'DATABASE_URL' } });
    fireEvent.change(screen.getByLabelText('DATABASE_URL value'), { target: { value: 'postgres://' } });
    fireEvent.keyDown(screen.getByLabelText('DATABASE_URL value'), { key: 'Enter' });
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Secrets' })).getAllByRole('listitem')).toHaveLength(2));
    expect(setRepositorySecret).toHaveBeenCalledWith('team', 'github:1', { name: 'DATABASE_URL', value: 'postgres://' });
    expect(saveRepositorySetup).not.toHaveBeenCalled();

    // What was written is still there, and the empty variable is left out.
    fireEvent.submit(dialog);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(saveRepositorySetup).toHaveBeenCalledWith('team', 'github:1', { script: 'npm ci && npm run build', environment: [{ name: 'REGION', value: 'eu' }] });
  });

  it('gives a member the script, the variables and the names of the secrets to read', async () => {
    const { dialog } = open(false);
    expect((await screen.findByText('npm ci')).tagName).toBe('PRE');
    expect(within(dialog).getByText('REGION')).toBeTruthy();
    expect(within(dialog).getByText('API_TOKEN')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
