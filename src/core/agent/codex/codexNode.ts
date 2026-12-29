import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface CodexNode {
  /** The search path of Codex's commands. With rights for Node, a link into the person's home stands there by its real path. */
  searchPath: string;
  /** What a restricted command reads to run that Node: its programs and the packages beside them. */
  readRoots: string[];
}

/**
 * Node as Codex's commands find it. A version manager keeps it in the person's home, which Codex's sandbox does not read,
 * so `npm test` ended there before it began. A right on a link does nothing in that sandbox, and a linked folder that it
 * cannot read on the search path stops each program that Node starts, so the real folders take the place of linked ones in
 * the home. Links elsewhere stay: the sandbox reads them, and Homebrew moves its own with each update.
 *
 * Only Node's own version gives rights, and of that no `etc`: npm can keep a sign-in there. A starter that picks the
 * version for each project (Volta, asdf, the shims of mise) and Homebrew's Node, whose libraries lie all over Homebrew,
 * give none. There a command needs an approval, as before.
 */
export async function codexNode(searchPath: string): Promise<CodexNode> {
  const none = { searchPath, readRoots: [] };
  if (process.platform === 'win32') return none;
  const entries = searchPath.split(path.delimiter);
  for (const entry of entries) {
    const program = path.isAbsolute(entry) ? await runnable(path.join(entry, 'node')) : undefined;
    if (!program) continue;
    const folder = path.dirname(program);
    const version = path.dirname(folder);
    const packages = path.join(version, 'lib', 'node_modules');
    const own = path.basename(program) === 'node' && path.basename(folder) === 'bin' && await fs.realpath(entry) === folder &&
      !isShared(version) && await fs.stat(path.join(packages, 'npm')).then((stat) => stat.isDirectory(), () => false);
    if (!own) return none;
    const home = await fs.realpath(os.homedir()).catch(() => os.homedir());
    const real = await Promise.all(entries.map(async (one) => {
      const target = path.isAbsolute(one) ? await fs.realpath(one).catch(() => one) : one;
      return one === entry || [one, target].some((at) => [home, os.homedir()].some((folder) => at.startsWith(`${folder}${path.sep}`))) ? target : one;
    }));
    return { searchPath: real.join(path.delimiter), readRoots: [folder, packages] };
  }
  return none;
}

/** The real path of a program that can run. */
async function runnable(candidate: string): Promise<string | undefined> {
  try {
    await fs.access(candidate, fs.constants.X_OK);
    return await fs.realpath(candidate);
  } catch {
    return undefined;
  }
}

/** Programs and scripts of the person lie beside each other there. */
function isShared(folder: string): boolean {
  const home = os.homedir();
  return [path.parse(folder).root, home, path.join(home, '.local')].includes(folder);
}
