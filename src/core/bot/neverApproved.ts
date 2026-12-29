/** What stands between two commands of one line. */
const BETWEEN = /&&|\|\||[;|&\n()`]|\$\(/u;
/** Programs whose `push` publishes to a registry. */
const REGISTRIES = ['docker', 'podman', 'buildah', 'gem', 'nuget', 'helm', 'oras', 'skopeo'];
/** The command lines of the Git hosts. */
const HOSTS = ['gh', 'glab', 'hub'];
/** What a script or a tool is called that lets something out: `npm publish`, `npm run release:patch`, `cargo publish`. Not a flag such as `--release`. */
const LETS_OUT = /^(?:[\w.-]+:)*(?:un)?(?:publish|release|deploy|semantic-release|goreleaser)(?::[\w.-]+)*$/iu;
/** Asks of `git tag` that only read. */
const ONLY_LISTS = /^(?:-l|--list|-n\d*|--contains|--no-contains|--points-at|--merged|--no-merged|--sort(?:=.*)?|--format(?:=.*)?)$/u;

/**
 * Whether a command names a release, a tag, a push, a merge at the Git host, or a deletion of a branch or of something
 * there. No right to approve covers these, also not for a command that the person approved before: the app pushes and
 * merges by rights of their own. What a script hides behind another name no app can read, so this only ever makes less.
 */
export function neverApproved(command: string): boolean {
  // `zsh -c 'git push'` is the same command, so quotes hide nothing.
  return command.replace(/["'\\]/gu, ' ').split(BETWEEN).some((part) => {
    const words = part.trim().split(/\s+/u);
    const names = words.map((word) => word.split('/').at(-1)!);
    const has = (...any: string[]) => any.some((word) => words.includes(word));
    if (words.some((word) => LETS_OUT.test(word))) return true;
    if (names.includes('git')) {
      const after = words.slice(names.indexOf('git') + 1);
      if (after.includes('push') || after.includes('send-pack')) return true;
      const tag = after.indexOf('tag');
      if (tag >= 0 && after.length > tag + 1 && !ONLY_LISTS.test(after[tag + 1]!)) return true;
      if (after.includes('branch') && after.some((word) => word === '--delete' || /^-[a-zA-Z]*[dD]/u.test(word))) return true;
      if (after.includes('update-ref') && after.some((word) => word === '-d' || word === '--stdin' || /^refs\/tags\//u.test(word))) return true;
    }
    if (names.some((name) => REGISTRIES.includes(name)) && has('push')) return true;
    if (names.includes('twine') && has('upload')) return true;
    return names.some((name) => HOSTS.includes(name)) && (has('delete', 'merge') || words.some((word) => /^(?:-X|--method=?)?DELETE$/iu.test(word)));
  });
}
