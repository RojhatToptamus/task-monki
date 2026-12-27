import type { RemoteProvider } from '../../shared/remoteWork';
import { git } from '../git/gitCli';

/** A template above this size is not read: it would leave a description no room. */
const TEMPLATE_MAX_BYTES = 32 * 1024;

/** Where each host looks for the template of a new request, the first place first. A folder is empty for the root. */
const PLACES: Readonly<Record<RemoteProvider, { folders: readonly string[]; name: RegExp }>> = {
  GITHUB: { folders: ['.github', '', 'docs'], name: /^pull_request_template(?:\.(?:md|txt))?$/iu },
  GITLAB: { folders: ['.gitlab/merge_request_templates'], name: /^default\.md$/iu }
};

/**
 * The repository's own template for a pull or merge request, as `commit` has it, or none. It is read
 * from Git, never from the checkout: a link in the folder or a change of the agent does not reach it.
 */
export async function readPullRequestTemplate(repositoryPath: string, commit: string, provider: RemoteProvider): Promise<string | undefined> {
  const { folders, name } = PLACES[provider];
  for (const folder of folders) {
    // <mode> <type> <object> <size>\t<path>
    const entries = (await git(repositoryPath, ['ls-tree', '-z', '-l', '--full-tree', commit, ...(folder ? ['--', `${folder}/`] : [])])).split('\0');
    for (const entry of entries) {
      const [, mode, object, size, path] = /^(\d+) blob (\S+) +(\d+)\t(.+)$/su.exec(entry) ?? [];
      if (!mode?.startsWith('100') || !name.test(path!.slice(path!.lastIndexOf('/') + 1))) continue;
      if (Number(size) > TEMPLATE_MAX_BYTES) return undefined;
      const text = (await git(repositoryPath, ['cat-file', 'blob', object!])).replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n').trim();
      // Not text: Git's output read as UTF-8 has a replacement for each byte that is none.
      return text && !/[\0\uFFFD]/u.test(text) ? text : undefined;
    }
  }
  return undefined;
}
