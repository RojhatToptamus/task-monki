import { git } from './gitCli';

const RESULT_LIMIT = 20;
const LIST_TIMEOUT_MS = 10_000;

/** Files of a repository's folder whose path holds the query's letters in order; the shortest and closest match first. */
export async function searchRepositoryFiles(folder: string, query: string): Promise<string[]> {
  const files = (await git(folder, ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '-z'], LIST_TIMEOUT_MS)).split('\0').filter(Boolean);
  const wanted = query.trim().toLocaleLowerCase();
  if (!wanted) return files.sort((left, right) => left.length - right.length).slice(0, RESULT_LIMIT);
  return files.flatMap((file) => {
    const score = closeness(file.toLocaleLowerCase(), wanted);
    return score === undefined ? [] : [{ file, score }];
  }).sort((left, right) => left.score - right.score || left.file.length - right.file.length).slice(0, RESULT_LIMIT).map(({ file }) => file);
}

function closeness(path: string, wanted: string): number | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name.startsWith(wanted)) return 0;
  if (name.includes(wanted)) return 1;
  if (path.includes(wanted)) return 2;
  let at = 0;
  for (const letter of path) if (letter === wanted[at]) at += 1;
  return at >= wanted.length ? 3 : undefined;
}
