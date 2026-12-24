import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../shared/contracts';
import type { GitHostLinkStatus } from '../../shared/gitHost';
import type { GitLabLinkBridge } from '../api/platform/platform';
import { RepositorySettings } from './RepositorySettings';

/** A link in main as the page reaches it through the desktop's bridge: a status it pushes, and steps. */
function link(first: GitHostLinkStatus) {
  const listeners = new Set<(status: GitHostLinkStatus) => void>();
  const push = (status: GitHostLinkStatus) => act(() => { for (const listener of listeners) listener(status); });
  const bridge: GitLabLinkBridge = {
    status: vi.fn(async () => first),
    connect: vi.fn(async () => first),
    disconnect: vi.fn(async () => first),
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  return { bridge, push };
}

const folder = (id: string, name: string, remote?: string): Repository => ({
  id, kind: 'FOLDER', name, path: `/work/${name}`, status: 'AVAILABLE', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
  remotes: remote ? [{ name: 'origin', url: remote, direction: 'fetch' }] : []
});
const repositories: Repository[] = [folder('repo-lab', 'lab', 'https://gitlab.com/group/sub/lab.git'), folder('repo-local', 'local')];

function renderRepositories(gitLab: GitLabLinkBridge) {
  return render(
    <RepositorySettings repositories={repositories} taskCounts={new Map([['repo-local', 2]])} gitLab={gitLab} addingRepository={false} revealLabel="Show in Finder"
      onAddRepository={async () => undefined} onRefreshRepository={async () => undefined} onReconnectRepository={async () => undefined}
      onDisconnectRepository={async () => undefined} onRevealRepository={async () => undefined} />
  );
}

/** A host's row: its glyph and name, its state and step, and under it the line its step needs. */
const card = (name: string) => screen.getByRole('group', { name });
const line = (name: string) => within(card(name)).getByRole('status').textContent;
const state = (name: string) => card(name).querySelector('.tm-settings__state')?.textContent;

describe('this computer\'s repositories in Settings › Repositories', () => {
  it('lists the folders added by hand, whose each is, opens to its folder and tasks, and says this build has no GitHub link', () => {
    renderRepositories(link({ state: 'disconnected' }).bridge);
    const row = (name: string) => screen.getByRole('group', { name });
    expect(within(row('local')).getByText('Local only')).toBeTruthy();
    // A GitLab folder is its namespace's, not Local only.
    expect(within(row('lab')).getByText('group/sub')).toBeTruthy();
    expect(within(row('lab')).queryByText('Local only')).toBeNull();
    fireEvent.click(within(row('local')).getByRole('button', { expanded: false }));
    expect(within(row('local')).getByText('/work/local')).toBeTruthy();
    expect(within(row('local')).getByText('2 tasks')).toBeTruthy();
    expect(state('GitHub')).toBe('Not in this build yet');
    expect(within(row('GitHub')).queryByRole('button')).toBeNull();
  });
});

describe('the GitLab row in Settings › Repositories', () => {
  function gitLab(first: GitHostLinkStatus) {
    const { bridge: lab, push } = link(first);
    renderRepositories(lab);
    return { lab, push };
  }
  const field = () => within(card('GitLab')).getByLabelText('GitLab access token');
  const paste = (token: string) => {
    fireEvent.change(field(), { target: { value: token } });
    fireEvent.click(within(card('GitLab')).getByRole('button', { name: 'Connect' }));
  };

  it('opens its token field in its row on Connect, hands the token to main alone, then shows the account with Disconnect', async () => {
    const { lab, push } = gitLab({ state: 'disconnected' });
    await waitFor(() => expect(state('GitLab')).toBe('Not connected'));
    expect(within(card('GitLab')).queryByLabelText('GitLab access token')).toBeNull();
    fireEvent.click(within(card('GitLab')).getByRole('button', { name: 'Connect' }));
    expect(line('GitLab')).toBe('Paste an access token with the api and write_repository scopes.');
    // Its Connect waits for a token: GitLab has no sign-in page to start.
    expect(within(card('GitLab')).getByRole('button', { name: 'Connect' }).hasAttribute('disabled')).toBe(true);

    paste('  glpat-abcdefghijklmnopqrstu  ');
    await waitFor(() => expect(lab.connect).toHaveBeenCalledWith('glpat-abcdefghijklmnopqrstu'));
    // The field forgets the token once main has it.
    await waitFor(() => expect((field() as HTMLInputElement).value).toBe(''));

    push({ state: 'connected', account: { login: 'lab-tester', id: 42 }, grantPage: 'https://gitlab.com/-/user_settings/personal_access_tokens' });
    expect(state('GitLab')).toBe('@lab-tester');
    expect(within(card('GitLab')).queryByLabelText('GitLab access token')).toBeNull();
    fireEvent.click(within(card('GitLab')).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(lab.disconnect).toHaveBeenCalledOnce());
  });

  it('says a refused token, an expired one, one this computer cannot keep, and where to revoke it after a disconnect', async () => {
    const { push } = gitLab({ state: 'error', error: 'TOKEN_REFUSED' });
    await waitFor(() => expect(line('GitLab')).toBe('GitLab didn\'t accept that token.'));
    expect(field().getAttribute('aria-invalid')).toBe('true');
    // A malformed paste never reaches GitLab, and GitLab reads a token without the scopes, so neither says
    // GitLab refused it. The scopes it needs stay named, as GitLab names them.
    push({ state: 'error', error: 'TOKEN_MALFORMED' });
    expect(line('GitLab')).toBe('That isn\'t a GitLab access token.');
    push({ state: 'error', error: 'TOKEN_SCOPES' });
    expect(line('GitLab')).toBe('That token needs the api and write_repository scopes.');
    expect(within(card('GitLab')).getByRole('status').querySelectorAll('code')).toHaveLength(2);

    push({ state: 'error', error: 'SIGN_IN_FAILED' });
    expect(line('GitLab')).toBe('Couldn\'t reach GitLab. Try again.');
    push({ state: 'expired', account: { login: 'lab-tester', id: 42 } });
    expect(line('GitLab')).toBe('Your GitLab token expired. Paste a new one.');
    expect(field()).toBeTruthy();
    push({ state: 'error', error: 'KEYCHAIN_UNAVAILABLE' });
    expect(line('GitLab')).toBe('This computer can\'t keep your GitLab token safely.');
    // Pasting again could not keep it either: no field, no step.
    expect(within(card('GitLab')).queryByLabelText('GitLab access token')).toBeNull();
    expect(within(card('GitLab')).queryByRole('button')).toBeNull();

    push({ state: 'disconnected', grantPage: 'https://gitlab.com/-/user_settings/personal_access_tokens' });
    expect(within(card('GitLab')).getByRole('link', { name: 'Revoke the token on GitLab too' }).getAttribute('href'))
      .toBe('https://gitlab.com/-/user_settings/personal_access_tokens');
    fireEvent.click(within(card('GitLab')).getByRole('button', { name: 'Connect' }));
    expect(field()).toBeTruthy();
  });

  // A control that is disabled while its step runs, then gone, drops the focus to the page.
  it('gives the focus to the next step: Disconnect once connected, the field once disconnected, the field again after a refusal', async () => {
    const { lab, push } = gitLab({ state: 'disconnected' });
    fireEvent.click(await within(card('GitLab')).findByRole('button', { name: 'Connect' }));
    field().focus();
    paste('glpat-abcdefghijklmnopqrstu');
    await waitFor(() => expect(lab.connect).toHaveBeenCalled());
    push({ state: 'connected', account: { login: 'lab-tester', id: 42 }, grantPage: 'https://gitlab.com/-/user_settings/personal_access_tokens' });
    await waitFor(() => expect(document.activeElement).toBe(within(card('GitLab')).getByRole('button', { name: 'Disconnect' })));

    fireEvent.click(within(card('GitLab')).getByRole('button', { name: 'Disconnect' }));
    push({ state: 'revoked', account: { login: 'lab-tester', id: 42 } });
    push({ state: 'disconnected', grantPage: 'https://gitlab.com/-/user_settings/personal_access_tokens' });
    await waitFor(() => expect(document.activeElement).toBe(field()));

    // Main refuses a paste while the field waits disabled; the focus the page took comes back to it.
    paste('glpat-abcdefghijklmnopqrstu');
    (document.activeElement as HTMLElement | null)?.blur();
    push({ state: 'error', error: 'TOKEN_REFUSED' });
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });
});
