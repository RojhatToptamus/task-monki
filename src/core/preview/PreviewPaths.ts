import fs from 'node:fs/promises';
import path from 'node:path';

/** As many links as a path may pass through before it counts as a loop, as the system's own lookup allows. */
const MAX_LINKS = 40;

/**
 * Canonicalizes a path that may not exist by resolving its nearest existing ancestor. A link whose
 * target is missing is followed to where it points, so the result says where the path would be,
 * not where its link sits.
 */
export async function canonicalProspectivePath(filePath: string): Promise<string> {
  const missingSegments: string[] = [];
  let candidate = path.resolve(filePath);
  let links = 0;
  while (true) {
    try {
      const realAncestor = await fs.realpath(candidate);
      return path.join(realAncestor, ...missingSegments.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const dangling = await fs.lstat(candidate).then((stat) => stat.isSymbolicLink(), () => false);
      if (dangling) {
        if (++links > MAX_LINKS) throw Object.assign(new Error(`Too many links in ${filePath}.`), { code: 'ELOOP' });
        candidate = path.resolve(path.dirname(candidate), await fs.readlink(candidate));
        continue;
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) throw error;
      missingSegments.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

export function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

export function assertPathWithin(root: string, candidate: string, context = 'Path'): void {
  if (!isPathWithin(root, candidate)) {
    throw new Error(`${context} escapes its owned root: ${candidate}`);
  }
}
