import { WORKTREE_FILES_AT_ONCE } from '../../shared/contracts';
import { git, UNATTENDED_GIT_ENV } from './gitCli';

/** Paths one `git check-ignore` judges at most, as many as This computer reads at once; more wait for the next. */
const IGNORE_BATCH_LIMIT = WORKTREE_FILES_AT_ONCE;
/** How long one batch's judging may take in all, its asks again included; what is left counts as ignored. */
const BATCH_DEADLINE_MS = 15_000;

interface Checkout {
  /** Each path asked and not yet judged, with who waits for it. */
  asked: Map<string, Array<(ignored: boolean) => void>>;
  /** A check is under way or about to start: what is asked meanwhile waits for the next. */
  checking: boolean;
}

/**
 * Whether Git ignores paths of a checkout, by its rules alone: a tracked file never is, and a
 * path need not exist. What is asked of one checkout in the same turn, or while a check of it runs,
 * goes to Git together in one `git check-ignore --stdin`, so a review's reads share a process; each
 * verdict comes from a check that began after it was asked. A path goes to Git as `./path`, so no
 * pathspec magic (`:/x`, `:(top)x`) applies. When Git cannot judge one path of a batch (one in a
 * submodule), the batch is asked again in halves, so that path costs a few calls and the others are
 * judged; that path counts as ignored. When Git cannot judge the checkout at all, or the batch's
 * time runs out, every path not yet judged counts as ignored, and nothing more is asked.
 */
export class GitIgnoreChecks {
  private readonly checkouts = new Map<string, Checkout>();

  ignores(cwd: string, relativePath: string): Promise<boolean> {
    let checkout = this.checkouts.get(cwd);
    if (!checkout) {
      checkout = { asked: new Map(), checking: false };
      this.checkouts.set(cwd, checkout);
    }
    const waiting = checkout.asked.get(relativePath) ?? [];
    checkout.asked.set(relativePath, waiting);
    const verdict = new Promise<boolean>((resolve) => waiting.push(resolve));
    if (!checkout.checking) {
      checkout.checking = true;
      const started = checkout;
      setImmediate(() => {
        this.check(cwd, started).catch(() => {
          // A check that broke judges nothing more: what still waits counts as ignored, and the next ask starts afresh.
          for (const waiters of started.asked.values()) for (const resolve of waiters) resolve(true);
          if (this.checkouts.get(cwd) === started) this.checkouts.delete(cwd);
        });
      });
    }
    return verdict;
  }

  private async check(cwd: string, checkout: Checkout): Promise<void> {
    const batch = [...checkout.asked].slice(0, IGNORE_BATCH_LIMIT);
    for (const [path] of batch) checkout.asked.delete(path);
    const verdicts = new Map<string, boolean>();
    try {
      await judge(cwd, batch.map(([path]) => path), Date.now() + BATCH_DEADLINE_MS, verdicts);
    } finally {
      for (const [path, waiting] of batch) for (const resolve of waiting) resolve(verdicts.get(path) ?? true);
    }
    if (checkout.asked.size > 0) await this.check(cwd, checkout);
    else this.checkouts.delete(cwd);
  }
}

/**
 * Judges `paths` into `verdicts`, splitting a batch Git could not judge in halves. `STOP` when Git
 * cannot judge the checkout at all, or the batch's time ran out: nothing more is asked.
 */
async function judge(cwd: string, paths: readonly string[], deadline: number, verdicts: Map<string, boolean>): Promise<'GO_ON' | 'STOP'> {
  const answer = await checkIgnore(cwd, paths, deadline);
  if (answer instanceof Map) {
    for (const [path, ignored] of answer) verdicts.set(path, ignored);
    return 'GO_ON';
  }
  if (answer === 'FAILED') return 'STOP';
  // One path Git cannot judge fails the call: alone, it counts as ignored; with others, each half is asked.
  if (paths.length === 1) return 'GO_ON';
  const half = Math.ceil(paths.length / 2);
  if (await judge(cwd, paths.slice(0, half), deadline, verdicts) === 'STOP') return 'STOP';
  return judge(cwd, paths.slice(half), deadline, verdicts);
}

/**
 * Git's verdict on each path, by the pattern that decides it (`--verbose --non-matching`): a path
 * a pattern excludes is ignored, and one a `!` pattern matches is not. `ONE_UNJUDGED` when Git
 * could not judge some path of them: it stopped on one (exit 128, naming a pathspec) or left one
 * out of its answer. `FAILED` for anything else: Git cannot open the checkout, did not answer by
 * `deadline`, or could not run.
 */
async function checkIgnore(cwd: string, paths: readonly string[], deadline: number): Promise<Map<string, boolean> | 'ONE_UNJUDGED' | 'FAILED'> {
  const timeout = deadline - Date.now();
  if (timeout <= 0) return 'FAILED';
  let out: string;
  try {
    out = await git(cwd, ['check-ignore', '--stdin', '-z', '--verbose', '--non-matching'], {
      // Git's own words, untranslated, so its pathspec refusal reads as such in any locale.
      timeout, env: { ...UNATTENDED_GIT_ENV, LC_ALL: 'C' }, stdin: paths.map((path) => `./${path}\0`).join('')
    });
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
    // Exit 1: Git ignores none of them, and still names each.
    if (failure.code === 1 && typeof failure.stdout === 'string') out = failure.stdout;
    else return failure.code === 128 && /pathspec/iu.test(String(failure.stderr ?? '')) ? 'ONE_UNJUDGED' : 'FAILED';
  }
  const fields = out.split('\0');
  const verdicts = new Map<string, boolean>();
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const [source, , pattern, named] = fields.slice(index, index + 4) as [string, string, string, string];
    if (named.startsWith('./')) verdicts.set(named.slice(2), source !== '' && !pattern.startsWith('!'));
  }
  return paths.every((path) => verdicts.has(path)) ? verdicts : 'ONE_UNJUDGED';
}
