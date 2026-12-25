/** A file that an answer names, as the person can open it. */
export interface FileReference {
  path: string;
  line?: number;
}

const FILE = /^(?:\.\/|\/)?(?:[\w@.()[\]+-]+\/)*[\w@.()[\]+-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/u;
/** Words with a dot that are no files: versions, domains, calls and members. */
const NOT_A_FILE = /^(?:v?\d|www\.|[\w-]+\.(?:com|org|net|io|dev|ai|app)$)/iu;
const KNOWN = new Set([
  'c', 'cc', 'cfg', 'conf', 'cpp', 'cs', 'css', 'csv', 'dart', 'env', 'ex', 'exs', 'go', 'gradle', 'graphql', 'h', 'hpp', 'html', 'ini', 'java', 'js', 'json',
  'jsx', 'kt', 'less', 'lock', 'log', 'lua', 'm', 'md', 'mdx', 'mjs', 'cjs', 'mts', 'cts', 'mm', 'php', 'plist', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf', 'prisma', 'proto',
  'py', 'pyi', 'rb', 'rs', 'scala', 'scss', 'sh', 'sql', 'swift', 'tf', 'toml', 'ts', 'tsx', 'txt', 'vue', 'xml', 'yaml', 'yml', 'zig', 'zsh'
]);

/** The file that `text` names, with its line where it gives one: `src/a.ts:12` or `src/a.ts#L12`. */
export function fileReference(text: string): FileReference | undefined {
  const match = /^(.+?)(?::(\d+)(?:[:-]\d+)*|#L(\d+)(?:-L?\d+)?)?$/u.exec(text.trim());
  if (!match) return undefined;
  let path = match[1]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A name with a stray percent sign is taken as it is.
  }
  if (path.includes('..') || NOT_A_FILE.test(path) || !FILE.test(path)) return undefined;
  if (!KNOWN.has(path.slice(path.lastIndexOf('.') + 1).toLowerCase())) return undefined;
  const line = Number(match[2] ?? match[3]);
  return { path: path.replace(/^\.\//u, ''), ...(Number.isFinite(line) && line > 0 ? { line } : {}) };
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  typescript: 'ts', ts: 'ts', tsx: 'tsx', javascript: 'js', js: 'js', jsx: 'jsx', css: 'css', json: 'json', jsonc: 'json',
  markdown: 'md', md: 'md', python: 'py', py: 'py', sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', yaml: 'yaml', yml: 'yaml'
};

/** A name whose extension picks the colors for a code block's language; none leaves it plain. */
export function codeLanguagePath(language: string | undefined): string {
  const extension = language ? EXTENSIONS[language.toLowerCase()] : undefined;
  return extension ? `code.${extension}` : 'code';
}
