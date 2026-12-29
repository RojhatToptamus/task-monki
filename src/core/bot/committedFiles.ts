import type { ChangedFile } from '../../shared/botGate';
import { inspectGitDiffEvidence } from '../../shared/diffEvidence';
import { changedFiles } from './leadFacts';

/** The files that a commit changes since it left its base, read from Git. Nothing where Git does not say all of them, because what is not known stops a merge. */
export async function committedFiles(git: (args: readonly string[]) => Promise<string>, base: string, head: string): Promise<ChangedFile[] | undefined> {
  try {
    const from = (await git(['merge-base', base, head])).trim();
    const diff = await git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', from, head]);
    if (inspectGitDiffEvidence(diff).completeness !== 'COMPLETE') return undefined;
    const scripts = async (commit: string, file: string) => {
      if (!(await git(['ls-tree', '--full-tree', '--name-only', commit, '--', file])).trim()) return '{}';
      return JSON.stringify((JSON.parse(await git(['show', `${commit}:${file}`])) as { scripts?: unknown }).scripts ?? {});
    };
    return await Promise.all(changedFiles(diff).map(async (file) => (
      /(?:^|\/)package\.json$/u.test(file.path) ? { ...file, scriptsChanged: await scripts(from, file.path) !== await scripts(head, file.path) } : file
    )));
  } catch {
    return undefined;
  }
}
