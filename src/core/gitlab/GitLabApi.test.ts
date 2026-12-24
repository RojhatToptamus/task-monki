import { describe, expect, it } from 'vitest';
import { withLentCredential } from '../../testSupport/gitHostLoan';
import { allowedGitLabCall, GitLabApi, gitLabLoanCredential } from './GitLabApi';

const project = 'group/app';
const own = 'projects/group%2Fapp';
const lent = { provider: 'GITLAB' as const, host: 'gitlab.com', path: project };

// A person's GitLab token carries the `api` scope: on a group Owner's token, one stray call could
// change or delete every project of the group. Each call is checked before it is sent.
describe('allowedGitLabCall', () => {
  it('allows every call the GitLab adapter makes on the lent project, and the reads it names elsewhere', () => {
    const allowed: Array<[string, string]> = [
      ['GET', own],
      ['GET', `${own}/merge_requests?state=opened&per_page=50`],
      ['GET', `${own}/merge_requests/7/approvals`],
      ['GET', `${own}/merge_requests/7/discussions?per_page=100&page=2`],
      ['GET', `${own}/repository/branches/task%2Fsave`],
      ['GET', `${own}/issues/12/notes?sort=desc&order_by=created_at&per_page=50`],
      ['GET', `${own}/jobs/31/trace`],
      ['POST', `${own}/merge_requests`],
      ['PUT', `${own}/merge_requests/7`],
      ['PUT', `${own}/merge_requests/7/merge`],
      ['POST', `${own}/merge_requests/7/notes`],
      ['POST', `${own}/merge_requests/7/discussions/abc123/notes`],
      ['PUT', `${own}/merge_requests/7/discussions/abc123`],
      ['POST', `${own}/jobs/31/retry`],
      // A fork's project and its pipeline's jobs, by numeric id, and the token's own account.
      ['GET', 'projects/4242'],
      ['GET', 'projects/4242/pipelines/9/jobs?per_page=100'],
      ['GET', 'user']
    ];
    for (const [method, endpoint] of allowed) expect([method, endpoint, allowedGitLabCall(method, endpoint, project)]).toEqual([method, endpoint, true]);
  });

  it('refuses another project, a group, a deletion, a settings write and a path that resolves elsewhere', () => {
    const refused: Array<[string, string]> = [
      // Another project, named by path, read or written.
      ['GET', 'projects/group%2Fother'],
      ['POST', 'projects/group%2Fother/merge_requests'],
      ['PUT', 'projects/4242/merge_requests/7/merge'],
      // A group, or the instance.
      ['GET', 'groups/12/projects'],
      ['PUT', 'groups/12'],
      ['GET', 'projects?membership=true'],
      // Deleting anything, the project included.
      ['DELETE', own],
      ['DELETE', `${own}/merge_requests/7`],
      ['DELETE', `${own}/repository/branches/task%2Fsave`],
      // The project's own settings, members, tokens and hooks.
      ['PUT', own],
      ['POST', `${own}/members`],
      ['POST', `${own}/access_tokens`],
      ['POST', `${own}/hooks`],
      ['PUT', `${own}/protected_branches/main`],
      ['POST', `${own}/repository/commits`],
      // Paths a URL resolves out of the project.
      ['POST', `${own}/../../groups/12/members`],
      ['GET', `${own}/%2e%2e/%2e%2e/groups/12`],
      ['GET', `${own}//merge_requests`],
      ['GET', `${own}/..\\..\\groups`],
      // fetch's parser drops tabs and newlines, which would leave a dot segment it then resolves.
      ['POST', `${own}/.\t./.\n./.\t./groups/1/members`],
      ['GET', `${own}/merge_requests/7\n`],
      // An encoded dot or slash GitLab may resolve, and a write's query, which GitLab reads as its body.
      ['PUT', `${own}/merge_requests/7/discussions/%2e%2e%2f%2e%2e%2fgroups`],
      ['POST', `${own}/merge_requests/7/discussions/a%2Fb/notes`],
      ['PUT', `${own}/merge_requests/7?state_event=close`]
    ];
    for (const [method, endpoint] of refused) expect([method, endpoint, allowedGitLabCall(method, endpoint, project)]).toEqual([method, endpoint, false]);
  });

  it('refuses a listed write whose body carries a field it does not send, such as another target project', () => {
    const opened = { source_branch: 'task/save', target_branch: 'main', title: 'Draft: Save', description: 'Saves.' };
    expect(allowedGitLabCall('POST', `${own}/merge_requests`, project, opened)).toBe(true);
    expect(allowedGitLabCall('POST', `${own}/merge_requests`, project, { ...opened, target_project_id: 4242 })).toBe(false);
    expect(allowedGitLabCall('PUT', `${own}/merge_requests/7`, project, { title: 'Save', state_event: 'close' })).toBe(false);
  });

  it('sends nothing for a refused call, and the call it allows', async () => {
    const sent: string[] = [];
    const api = new GitLabApi({
      fetch: async (url, init) => {
        sent.push(`${init?.method} ${String(url)}`);
        return new Response('{}', { status: 200 });
      }
    });
    const credential = gitLabLoanCredential({ token: `glpat-${'a'.repeat(20)}`, repository: { owner: 'group', name: 'app' }, urls: ['https://gitlab.com/group/app.git'] });
    await withLentCredential(credential, async () => {
      await expect(api.request({ repository: lent, endpoint: 'projects/group%2Fother/merge_requests', method: 'POST', body: { title: 'x' } }))
        .rejects.toThrow('Task Monki does not make that GitLab call (POST projects/group%2Fother/merge_requests).');
      await expect(api.request({ repository: lent, endpoint: own, method: 'PUT', body: { visibility: 'public' } })).rejects.toThrow('does not make that GitLab call');
      await expect(api.request({ repository: lent, endpoint: own, method: 'DELETE' as 'PUT' })).rejects.toThrow('does not make that GitLab call');
      expect(sent).toEqual([]);
      await api.request({ repository: lent, endpoint: `${own}/merge_requests/7` });
    });
    expect(sent).toEqual([`GET https://gitlab.com/api/v4/${own}/merge_requests/7`]);
  });
});
