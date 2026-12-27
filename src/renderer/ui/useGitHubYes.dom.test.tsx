import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { callWithSteps } from '../api/serverSteps';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { useGitHubYes } from './useGitHubYes';

function Push({ push, allowGitHub }: { push(): Promise<unknown>; allowGitHub(repository: string): Promise<void> }) {
  const yes = useGitHubYes({ facts: { name: 'my-server' } as never, allowGitHub });
  const action = useAction();
  return <>
    <button type="button" onClick={() => void action.run(() => yes.run(push))}>Push</button>
    <ActionError error={action.error} />
    {yes.dialog({ current: null })}
  </>;
}

it('asks for the repository that the server wanted, and makes the call again after a yes alone', async () => {
  const allowed = new Set<string>();
  const call = vi.fn(async () => { if (!allowed.has('dana/shop')) throw new Error('refused'); return 'pushed'; });
  const end = vi.fn(async (_step: number, done: boolean) => (done ? {} : { wanted: 'dana/shop' }));
  const push = callWithSteps({ call }, { name: 'my-server', appearance: {} as never, gitHub: { begin: vi.fn(async () => 7), end, allow: vi.fn() } });
  const allowGitHub = vi.fn(async (repository: string) => void allowed.add(repository));
  render(<Push push={() => push('createPullRequest', { taskId: 'task' })} allowGitHub={allowGitHub} />);

  fireEvent.click(screen.getByRole('button', { name: 'Push' }));
  await screen.findByRole('dialog', { name: 'Let my-server use dana/shop on GitHub?' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // The person decided it, so nothing tells them.
  expect(screen.queryByRole('alert')).toBeNull();
  expect(call).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'Push' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  expect(allowGitHub).toHaveBeenCalledExactlyOnceWith('dana/shop');
  await waitFor(() => expect(end).toHaveBeenLastCalledWith(7, true));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reads a new task\'s bases without GitHub, and a delivery never', async () => {
  const call = vi.fn(async () => 'done');
  const calls = callWithSteps({ call }, { name: 'my-server', appearance: {} as never, gitHub: { begin: vi.fn(async () => { throw new Error('There is no connection to the server.'); }), end: vi.fn(), allow: vi.fn() } });
  expect(await calls('inspectWorktreePreparation', { taskId: 'task' })).toBe('done');
  await expect(calls('createPullRequest', { taskId: 'task' })).rejects.toThrow('There is no connection');
  expect(call).toHaveBeenCalledOnce();
});
