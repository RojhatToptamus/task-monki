import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { GitHostLinksBridge } from '../../api/platform/platform';
import { GitHostLinksProvider } from '../gitHostLinks';
import { FolderDialog, type FolderQuestion } from './FolderDialog';

const field = () => screen.getByLabelText('Folder or GitHub repository');
const write = (value: string) => fireEvent.change(field(), { target: { value } });

function show(question: Partial<FolderQuestion>, state: 'connected' | 'disconnected' = 'connected') {
  const [onClose, openSettings] = [vi.fn(), vi.fn()];
  const bridge = { status: vi.fn(async () => ({ state, ...(state === 'connected' ? { account: { login: 'dana' } } : {}) })), onStatus: () => () => undefined } as unknown as GitHostLinksBridge;
  render(<GitHostLinksProvider bridge={bridge} openSettings={openSettings}>
    <FolderDialog question={{ title: 'Add a project on my-server', step: 'Add', busy: 'Adding…', take: vi.fn(), get: vi.fn(), place: '~/code', ...question }} onClose={onClose} />
  </GitHostLinksProvider>);
  return { onClose, openSettings };
}

it('takes a folder or a repository in one field, and says of a repository where it goes and what the server does with it', async () => {
  const [take, get] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
  const { onClose } = show({ take, get });
  write('~/code/dana/shop');
  expect(screen.queryByText(/It goes to/u)).toBeNull();
  write('https://github.com/dana/shop.git');
  expect(await screen.findByText('It goes to ~/code/shop. The server reads the repository while its page is open here. It pushes and opens pull requests only when you press, as @dana. Your sign-in stays on this computer.')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(get).toHaveBeenCalledWith('dana/shop', expect.anything());
  expect(take).not.toHaveBeenCalled();
});

it('cancels a repository on its way with its button alone, and closes without a failure', async () => {
  const get: FolderQuestion['get'] = (_repository, { signal, onPercent }) => {
    onPercent(42);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('gone'))));
  };
  const { onClose } = show({ get });
  write('dana/shop');
  fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
  await screen.findByRole('button', { name: 'Getting it… 42%' });
  fireEvent.keyDown(field(), { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it('leads to the sign-in first where GitHub is not connected', async () => {
  const { openSettings } = show({}, 'disconnected');
  write('dana/shop');
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }));
  expect(openSettings).toHaveBeenCalled();
});
