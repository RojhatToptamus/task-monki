import { describe, expect, it } from 'vitest';
import type { Repository } from '../../shared/contracts';
import { deliveryProvider } from './deliveryWords';

const task = { projection: {} };
const folder = (...urls: string[]): Pick<Repository, 'kind' | 'remotes'> => ({
  kind: 'FOLDER',
  remotes: urls.map((url, index) => ({ name: index === 0 ? 'origin' : `other-${index}`, url, direction: 'fetch' as const }))
});

describe('deliveryProvider', () => {
  it('reads the host from the repository record as core does: a folder delivers where its origin is', () => {
    expect(deliveryProvider(task, folder('https://gitlab.com/acme/tools.git', 'https://github.com/acme/tools.git'))).toBe('GITLAB');
    expect(deliveryProvider(task, folder('https://github.com/acme/tools.git', 'https://gitlab.com/acme/tools.git'))).toBe('GITHUB');
    expect(deliveryProvider(task, { kind: 'GIT_HOST', remotes: [], gitHost: { provider: 'GITHUB', id: 'github:11', owner: 'acme', name: 'widgets' } })).toBe('GITHUB');
    // A task this client holds no record for reads its opened item's or pull request's host.
    expect(deliveryProvider({ projection: { githubPullRequestUrl: 'https://gitlab.com/acme/tools/-/merge_requests/3' } })).toBe('GITLAB');
  });
});
