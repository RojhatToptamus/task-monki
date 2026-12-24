import path from 'node:path';
import { GITHUB_ENDPOINTS, gitHubTokens } from '../core/github/gitHubAccount';
import { GITLAB_ENDPOINTS, gitLabTokens } from '../core/gitlab/gitLabAccount';
import type { GitHostLinkStatus } from '../shared/gitHost';
import type { RemoteProvider } from '../shared/remoteWork';
import type { ConnectionKeyEncryption } from './connectionKeys';
import { GitHostTokenLink, type GitHostLink } from './gitHostLink';
import { GitHubLink } from './gitHubLink';

/**
 * Where each Git host is for this computer: its own addresses, or in a development build a stand-in's
 * named by `TASK_MONKI_<HOST>_URL` and `TASK_MONKI_<HOST>_API_URL`. A packaged app takes no override,
 * so nothing in its environment sends the person's token elsewhere.
 */
export function gitHostEndpoints(env: NodeJS.ProcessEnv, packaged: boolean): Record<RemoteProvider, { webUrl: string; apiUrl: string }> {
  const at = (provider: RemoteProvider, own: { webUrl: string; apiUrl: string }) => {
    const webUrl = env[`TASK_MONKI_${provider}_URL`]?.trim();
    const apiUrl = env[`TASK_MONKI_${provider}_API_URL`]?.trim();
    if (packaged || !webUrl || !apiUrl) return own;
    return { webUrl: webUrl.replace(/\/+$/u, ''), apiUrl: apiUrl.replace(/\/+$/u, '') };
  };
  return { GITHUB: at('GITHUB', GITHUB_ENDPOINTS), GITLAB: at('GITLAB', GITLAB_ENDPOINTS) };
}

/** This computer's Git host links, a pasted token of each in a file of its own in the profile. */
export function createGitHostLinks(input: {
  userDataDir: string;
  encryption: ConnectionKeyEncryption;
  endpoints: ReturnType<typeof gitHostEndpoints>;
  emitStatus(provider: RemoteProvider, status: GitHostLinkStatus): void;
}): Record<RemoteProvider, GitHostLink> {
  const { userDataDir, encryption, endpoints } = input;
  const kept = (provider: RemoteProvider, key: string) => ({
    key, encryption, file: path.join(userDataDir, `${key}-link.json`), emitStatus: (status: GitHostLinkStatus) => input.emitStatus(provider, status)
  });
  return {
    GITHUB: new GitHubLink({ ...kept('GITHUB', 'github'), tokens: gitHubTokens(endpoints.GITHUB), cwd: userDataDir }),
    GITLAB: new GitHostTokenLink({ ...kept('GITLAB', 'gitlab'), tokens: gitLabTokens(endpoints.GITLAB) })
  };
}
