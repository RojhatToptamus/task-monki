import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { HostRequestError } from '../api/hostTransports';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { useCommitIdentity } from './useCommitIdentity';

const refused = new HostRequestError('Git has no name and email for your commits.', 'COMMIT_IDENTITY_REQUIRED');

function Commit({ commit, updateAppSettings }: { commit(): Promise<unknown>; updateAppSettings: Parameters<typeof useCommitIdentity>[0]['updateAppSettings'] }) {
  const identity = useCommitIdentity({ updateAppSettings });
  const action = useAction();
  return <>
    <button type="button" onClick={() => void action.run(() => identity.run(commit))}>Commit</button>
    <ActionError error={action.error} />
    {identity.dialog({ current: null })}
  </>;
}

it('asks for the name a refused commit needs, keeps it, and commits again; canceled, the step ends without a word', async () => {
  const commit = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockResolvedValue(undefined);
  const updateAppSettings = vi.fn(async () => undefined as never);
  render(<Commit commit={commit} updateAppSettings={updateAppSettings} />);

  fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(updateAppSettings).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Dana Reyes' } });
  expect(screen.getByRole('button', { name: 'Save and commit' }).hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and commit' }));

  await waitFor(() => expect(commit).toHaveBeenCalledTimes(3));
  expect(updateAppSettings).toHaveBeenCalledExactlyOnceWith({ commitIdentity: { name: 'Dana Reyes', email: 'dana@example.invalid' } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
});
