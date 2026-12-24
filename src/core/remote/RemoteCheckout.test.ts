import { describe, expect, it } from 'vitest';
import { fakeGitHubToken } from '../../testSupport/fakeGitHub';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { gitHostGitAddress } from './RemoteCheckout';

describe('where Task Monki\'s Git reaches a Git host\'s repository', () => {
  // Over SSH, a read or a push would use the person's own keys.
  it('goes over https, never SSH: to the loan\'s address in a loan for the repository, otherwise the remote\'s https address or its host\'s', async () => {
    const credential = lentGitHubCredential({ token: fakeGitHubToken('ghu'), repository: { owner: 'acme', name: 'widgets' }, urls: ['https://lent.test/acme/widgets.git'] });

    expect(gitHostGitAddress('git@github.com:acme/widgets.git')).toBe('https://github.com/acme/widgets.git');
    expect(gitHostGitAddress('ssh://git@github.com/acme/widgets')).toBe('https://github.com/acme/widgets.git');
    expect(gitHostGitAddress('https://github.com/acme/widgets')).toBe('https://github.com/acme/widgets');
    expect(gitHostGitAddress('git@gitlab.com:group/sub/widgets.git')).toBe('https://gitlab.com/group/sub/widgets.git');
    expect(gitHostGitAddress('git@example.com:acme/widgets.git')).toBeUndefined();
    await withLentCredential(credential, async () => {
      expect(gitHostGitAddress('git@github.com:acme/widgets.git')).toBe('https://lent.test/acme/widgets.git');
      expect(gitHostGitAddress('git@github.com:acme/other.git')).toBe('https://github.com/acme/other.git');
      // A GitLab project of the same path is not the one lent for.
      expect(gitHostGitAddress('git@gitlab.com:acme/widgets.git')).toBe('https://gitlab.com/acme/widgets.git');
    });
  });
});
