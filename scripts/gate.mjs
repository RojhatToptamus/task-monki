// The local gate (AGENTS.md): every check a pull request must pass, started in parallel on
// this machine. Each step writes its own log under .local/gate/. A failed step never stops
// the others, and the summary lists every failure with its log and, for test steps, the
// failing tests. Nothing is retried and no time limit is changed.
//
//   npm run gate                 the full gate, once at the end of every pull request
//   npm run gate -- --changed    only what the changes since the merge base can reach
//   --base <ref>                 compare with <ref> instead of origin/main
//   npm run gate -- --exclusive -- <command> [args]
//                                runs another heavy check under the same machine-wide lock, so
//                                it never overlaps a gate
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.local', 'gate');

/**
 * Test workers for the main suite, measured on a 14-core Mac with the suite alone: 2 workers
 * 692 s, 4 workers 387 s, 8 workers 409 s with 32 failed tests, 12 workers 463 s with
 * failures. The tests do real Git, process and SQLite work, and under that load a SQLite
 * commit takes 6 to 58 ms instead of 0.25 ms: past 4 workers the disk, not the cores, sets
 * the pace, and time limits start to fail. `vite.config.ts` keeps 2 for a plain `npm test`,
 * which runs without the gate's lock beside other sessions.
 */
export function workerBudget(cores) {
  return cores >= 8 ? 4 : 2;
}

/**
 * The main suite's `*.system.test.*` files run alone, after the rest. Together the two steps
 * run every file `npm test` runs, each once.
 */
export const SYSTEM_TESTS = '**/*.system.test.*';
export const ALL_BUT_SYSTEM_TESTS = '**/!(*.system).test.{ts,tsx,mjs}';

function vitestStep(name, configArgs, workers) {
  const report = path.join(OUT, `${name.replaceAll(':', '-')}.json`);
  return {
    name,
    command: 'npx',
    args: [
      'vitest', 'run', ...configArgs, ...(workers ? [`--maxWorkers=${workers}`] : []),
      '--reporter=default', '--reporter=json', `--outputFile.json=${report}`
    ],
    report
  };
}

/**
 * The full gate as lanes: the lanes run at the same time, the steps in a lane one after
 * another. The suites that write to disk share one lane, so they never compete for it. The small
 * checks run at once; the type checks, builds and DOM suite wait for the main suite: its workers
 * keep the machine at a load of about 8 with Git processes, and beside them a DOM test's wait or
 * an integration test's time limit runs out.
 */
export function fullLanes({ base, cores }) {
  const npm = (script) => ({ name: script, command: 'npm', args: ['run', '--silent', script] });
  return [
    [
      vitestStep('test', ['--exclude', SYSTEM_TESTS], workerBudget(cores)),
      vitestStep('test:system', ['--exclude', ALL_BUT_SYSTEM_TESTS], 1),
      npm('test:agent-workflow')
    ],
    [
      npm('check:architecture'),
      npm('check:themes'),
      npm('check:codex-protocol'),
      { name: 'whitespace', command: 'git', args: ['diff', '--check', base] },
      { waitFor: 'test' },
      npm('typecheck'),
      npm('build'),
      vitestStep('test:renderer:dom', ['--config', 'vitest.renderer.config.ts'])
    ]
  ];
}

/** How long a lock folder may have no owner record before it is taken over: its maker writes one at once. */
export const UNOWNED_GRACE_MS = 10_000;

/**
 * One gate at a time on this machine. Sessions in other worktrees run gates too, and two
 * suites at once push tests past their time limits, so a second gate waits for the first.
 * A lock left by a process that no longer exists is taken over, and so is one with no owner
 * record after `UNOWNED_GRACE_MS`: a gate stopped while it frees the lock, or one that died
 * before it wrote its record, leaves the folder alone.
 */
export async function acquireGateLock(directory = path.join(os.tmpdir(), 'task-monki-gate.lock'), { wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = console.log } = {}) {
  const ownerFile = path.join(directory, 'owner.json');
  // Whole or absent, never half written: a record that cannot be read means no owner.
  const writeOwner = (owner) => {
    const partial = path.join(directory, `owner.${process.pid}.partial`);
    fs.writeFileSync(partial, JSON.stringify(owner));
    fs.renameSync(partial, ownerFile);
  };
  let announced = 0;
  for (;;) {
    try {
      fs.mkdirSync(directory);
      const owner = { pid: process.pid, cwd: ROOT, started: new Date().toISOString() };
      writeOwner(owner);
      const release = () => fs.rmSync(directory, { recursive: true, force: true });
      // What the holder adds for those who wait: its command and when it last wrote output.
      release.update = (fields) => writeOwner(Object.assign(owner, fields));
      return release;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let owner;
    try {
      owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
    } catch {
      owner = undefined;
    }
    let unownedFor = 0;
    if (!owner) {
      try {
        // The folder's time is when its record was last written or removed.
        unownedFor = Date.now() - fs.statSync(directory).mtimeMs;
      } catch {
        continue;
      }
    }
    if (owner ? !processExists(owner.pid) : unownedFor >= UNOWNED_GRACE_MS) {
      fs.rmSync(directory, { recursive: true, force: true });
      continue;
    }
    if (!announced || Date.now() - announced >= 300_000) {
      const minutes = (since) => Math.round((Date.now() - Date.parse(since)) / 60_000);
      const held = owner?.started ? ` for ${minutes(owner.started)} min` : '';
      const what = owner?.command ? `: ${owner.command}` : '';
      const quiet = owner?.lastOutput ? `, no output for ${minutes(owner.lastOutput)} min` : '';
      log(`Waiting for the gate already running${owner ? ` in ${owner.cwd} (pid ${owner.pid})` : ''}${what}, held${held}${quiet}.`);
      announced = Date.now();
    }
    await wait(2000);
  }
}

function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Ends a process group, every process in it, and waits until it is gone. */
export async function endGroup(pid, { signal = 'SIGTERM', graceMs = 15_000 } = {}) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    process.kill(-pid, signal);
  } catch {
    return;
  }
  for (let waited = 0; waited < graceMs && groupAlive(pid); waited += 100) await wait(100);
  if (!groupAlive(pid)) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    return;
  }
  for (let waited = 0; waited < 5_000 && groupAlive(pid); waited += 100) await wait(100);
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function mergeBase(ref = 'origin/main') {
  for (const candidate of [ref, 'main']) {
    const result = spawnSync('git', ['merge-base', 'HEAD', candidate], { cwd: ROOT, encoding: 'utf8' });
    if (result.status === 0) return result.stdout.trim();
  }
  throw new Error(`No merge base with ${ref} or main.`);
}

/**
 * Inputs every test reads, or that decide which tests run and how: a change to one runs the
 * full suite, because no import graph leads from it to the tests it changes.
 */
export const FULL_SUITE_INPUTS = [
  [/^package(-lock)?\.json$/, 'dependencies and scripts'],
  [/^(vite\.config\.ts|vitest\.renderer\.config\.ts)$/, 'test configuration'],
  [/(^|\/)tsconfig[^/]*\.json$/, 'TypeScript configuration'],
  [/^src\/testSupport\//, 'shared test support, setup files and fake programs'],
  [/^src\/renderer\/test\//, 'the DOM suite setup'],
  [/^scripts\/gate\.mjs$/, 'the gate itself'],
  [/^\.(nvmrc|node-version)$/, 'the Node version']
];

const CODE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/u;
const DOCS_FILE = /^(docs\/.+|[^/]+\.md)$/u;
const IMPORT_LINE = /^\s*(import|export)\b|\bfrom\s+['"]|\brequire\(|\bimport\(|vi\.(mock|importActual)\(/u;

/**
 * Sorts changed paths for selective mode. Vitest's related mode follows imports only, so
 * anything a test reaches another way sends the whole suite: a file the full-suite list
 * names, a file that is not a module, a deleted module, or a module another file names as a
 * path (to start it as a process or read it), as `src/core/process/owned-process-launcher.mjs` is.
 * `references(file)` returns the files that name it that way.
 */
export function classifyChanges(changes, { references }) {
  const full = [];
  const code = [];
  const docs = [];
  for (const { path: file, deleted } of changes) {
    const input = FULL_SUITE_INPUTS.find(([pattern]) => pattern.test(file));
    if (input) {
      full.push(`${file}: ${input[1]}`);
    } else if (DOCS_FILE.test(file)) {
      const named = references(file);
      if (named.length) full.push(`${file}: ${named[0]} reads it by path`);
      else docs.push(file);
    } else if (!CODE_FILE.test(file)) {
      full.push(`${file}: not a module, so no import leads a test to it`);
    } else if (deleted) {
      full.push(`${file}: deleted, so no import leads a test to it`);
    } else {
      const named = references(file);
      if (named.length) full.push(`${file}: ${named[0]} names it as a path, not an import`);
      else code.push(file);
    }
  }
  return { full, code, docs };
}

/** Changed paths since `base`: committed, staged, unstaged and untracked. */
export function changedFiles(base) {
  const git = (args) => {
    const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.split('\n').filter(Boolean);
  };
  const changes = new Map();
  for (const line of git(['diff', '--name-status', '--no-renames', base])) {
    const [status, file] = line.split('\t');
    changes.set(file, { path: file, deleted: status === 'D' });
  }
  for (const file of git(['ls-files', '--others', '--exclude-standard'])) {
    changes.set(file, { path: file, deleted: false });
  }
  return [...changes.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// A line that turns a string into a file it starts or reads, not data that looks like a path.
const PATH_USE = /\bpath\.(join|resolve)\(|new URL\(|\b(readFile|readFileSync|createReadStream|existsSync|stat|statSync|spawn|spawnSync|fork|execFile|execFileSync)\(|require\.resolve\(/u;
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/u;

/** Tracked code files, other than the file itself, that start or read it by path. */
export function pathReferences(file) {
  const needle = DOCS_FILE.test(file) ? file : path.basename(file);
  const result = spawnSync(
    'git',
    ['grep', '-n', '-F', '-e', needle, '--', '*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.mjs', '*.cjs'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  const quoted = new RegExp(`['"\`/]${needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}['"\`]`, 'u');
  const named = new Set();
  // A line of a file checked out with CRLF ends in both.
  for (const line of result.stdout.split(/\r?\n/u)) {
    const match = /^([^:]+):\d+:(.*)$/u.exec(line);
    if (!match || match[1] === file) continue;
    const text = match[2];
    if (COMMENT_LINE.test(text) || IMPORT_LINE.test(text) || !quoted.test(text) || !PATH_USE.test(text)) continue;
    named.add(match[1]);
  }
  return [...named];
}

const touches = (files, pattern) => files.some((file) => pattern.test(file));

/** Selective lanes: the related tests of each suite and the checks whose inputs changed. */
export function selectiveLanes({ base, cores, code }) {
  const npm = (script) => ({ name: script, command: 'npm', args: ['run', '--silent', script] });
  const related = (name, configArgs, workerCount) => {
    const step = vitestStep(name, configArgs, workerCount);
    return { ...step, args: ['vitest', 'related', ...code, '--run', '--passWithNoTests', ...step.args.slice(2)], allowEmpty: true };
  };
  const diskLane = [];
  const cpuLane = [
    npm('check:architecture'),
    npm('check:themes'),
    npm('check:codex-protocol'),
    { name: 'whitespace', command: 'git', args: ['diff', '--check', base] }
  ];
  if (code.length) {
    diskLane.push(related('test (related)', ['--exclude', SYSTEM_TESTS], workerBudget(cores)));
    diskLane.push(related('test:system (related)', ['--exclude', ALL_BUT_SYSTEM_TESTS], 1));
    if (touches(code, /^src\/(core|host|dev)\//u)) diskLane.push(npm('test:agent-workflow'));
    cpuLane.push({ waitFor: 'test (related)' });
    if (touches(code, /\.(ts|tsx|mts|cts)$/u)) cpuLane.push(npm('typecheck'));
    if (touches(code, /^src\//u)) cpuLane.push(npm('build'));
    cpuLane.push(related('test:renderer:dom (related)', ['--config', 'vitest.renderer.config.ts']));
  }
  return [diskLane, cpuLane].filter((lane) => lane.length);
}

/** A file of this repository as Git names it, on every system. */
const repositoryPath = (root, file) => path.relative(root, file).replaceAll(path.sep, '/');

/** The failed tests a Vitest JSON report names, as "file > test" lines. */
export function failedTests(report, root = ROOT) {
  const failed = [];
  for (const file of report.testResults ?? []) {
    const name = repositoryPath(root, file.name);
    const assertions = file.assertionResults ?? [];
    const failures = assertions.filter((entry) => entry.status === 'failed');
    for (const entry of failures) {
      const reason = (entry.failureMessages?.[0] ?? '').split('\n')[0].slice(0, 160);
      failed.push(`${name} > ${entry.fullName ?? entry.title}${reason ? `: ${reason}` : ''}`);
    }
    if (file.status === 'failed' && failures.length === 0) {
      failed.push(`${name}: ${(file.message ?? 'failed to run').split('\n')[0].slice(0, 160)}`);
    }
  }
  return failed;
}

/**
 * A step passes only when it exits 0 and, for a test step, its report exists and counts no
 * failure. A test step that wrote no report fails, so a crash cannot read as a pass.
 */
export function judge(step, exitCode, readReport = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))) {
  const problems = [];
  if (exitCode !== 0) problems.push(`exit code ${exitCode}`);
  let failures = [];
  let counts;
  let skippedFiles = [];
  if (step.report) {
    let report;
    try {
      report = readReport(step.report);
    } catch {
      if (!(step.allowEmpty && exitCode === 0)) problems.push('no test report');
    }
    if (report) {
      failures = failedTests(report);
      skippedFiles = (report.testResults ?? [])
        .filter((file) => (file.assertionResults ?? []).length > 0 &&
          file.assertionResults.every((entry) => ['skipped', 'pending', 'todo'].includes(entry.status)))
        .map((file) => repositoryPath(ROOT, file.name));
      counts = { passed: report.numPassedTests ?? 0, failed: report.numFailedTests ?? 0, skipped: (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0), files: report.numTotalTestSuites ?? 0 };
      if (report.numFailedTests > 0 || report.numFailedTestSuites > 0 || report.success === false) {
        problems.push(`${report.numFailedTests ?? 0} failed tests, ${report.numFailedTestSuites ?? 0} failed files`);
      }
      if ((report.numTotalTestSuites ?? 0) === 0 && !step.allowEmpty) problems.push('no test file ran');
    }
  }
  return { passed: problems.length === 0, exitCode, problems, failures, ...(counts ? { counts, skippedFiles } : {}) };
}

function runStep(step, children) {
  const log = path.join(OUT, `${step.name.replaceAll(':', '-')}.log`);
  if (step.report) fs.rmSync(step.report, { force: true });
  const output = fs.openSync(log, 'w');
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(step.command, step.args, {
      cwd: ROOT,
      stdio: ['ignore', output, output],
      detached: process.platform !== 'win32',
      env: { ...process.env, FORCE_COLOR: '0' }
    });
    children.add(child);
    const finish = (code) => {
      children.delete(child);
      fs.closeSync(output);
      const seconds = (Date.now() - started) / 1000;
      resolve({ step, log, seconds, ...judge(step, code) });
    };
    child.once('error', () => finish(-1));
    child.once('exit', (code, signal) => finish(code ?? (signal ? 128 : -1)));
  });
}

/**
 * How long this machine slept since `start`, in ms: the wall clock went on while the monotonic
 * clock, which stops during sleep, did not. Test times across a sleep mean nothing.
 */
export function sleptMs(start, now = { wall: Date.now(), monotonic: performance.now() }) {
  return (now.wall - start.wall) - (now.monotonic - start.monotonic);
}

const SLEEP_LIMIT_MS = 30_000;

export function summary(results, wallSeconds, load) {
  const lines = [];
  const width = Math.max(...results.map((result) => result.step.name.length));
  for (const result of [...results].sort((a, b) => b.seconds - a.seconds)) {
    const mark = result.passed ? 'ok  ' : 'FAIL';
    const counts = result.counts ? `  ${result.counts.passed} passed, ${result.counts.failed} failed, ${result.counts.skipped} skipped` : '';
    lines.push(`${mark} ${result.step.name.padEnd(width)} ${result.seconds.toFixed(1).padStart(6)} s  exit ${result.exitCode}${counts}`);
  }
  const failed = results.filter((result) => !result.passed);
  lines.push('');
  lines.push(`${results.length - failed.length} of ${results.length} steps passed in ${wallSeconds.toFixed(1)} s${load === undefined ? '' : ` (load ${load.toFixed(1)} at the end)`}.`);
  // A file whose every test skipped did not check anything here; say so, so it is not read as a pass.
  for (const result of results) {
    for (const file of result.skippedFiles ?? []) {
      lines.push(`Skipped in ${result.step.name}: ${file} (every test in it skipped: its condition was not met on this machine).`);
    }
  }
  for (const result of failed) {
    lines.push('');
    lines.push(`FAILED ${result.step.name}: ${result.problems.join(', ')}`);
    lines.push(`  log: ${path.relative(ROOT, result.log)}`);
    for (const failure of result.failures) lines.push(`  ${failure}`);
  }
  return { text: lines.join('\n'), passed: failed.length === 0 };
}

/**
 * Runs one command while this machine's gate lock is held, and exits with its code. The command
 * runs in a process group of its own; stopping this run, or the command's end, ends the whole
 * group before the lock goes, so nothing it started runs on beside the next gate. A command that
 * writes nothing for a while is reported, with how long it has held the lock; it is not stopped.
 */
async function exclusive(command) {
  if (command.length === 0) throw new Error('Name a command after --exclusive --.');
  const release = await acquireGateLock();
  process.once('exit', release);
  const silenceMs = Number(process.env.TASK_MONKI_GATE_SILENCE_MS) || 10 * 60_000;
  const started = Date.now();
  let lastOutput = Date.now();
  release.update({ command: command.join(' '), lastOutput: new Date(lastOutput).toISOString() });
  const child = spawn(command[0], command.slice(1), { cwd: process.cwd(), stdio: ['inherit', 'pipe', 'pipe'], detached: true });
  const heard = () => {
    lastOutput = Date.now();
  };
  child.stdout.on('data', (chunk) => { heard(); process.stdout.write(chunk); });
  child.stderr.on('data', (chunk) => { heard(); process.stderr.write(chunk); });
  let reported = 0;
  const watch = setInterval(() => {
    release.update({ lastOutput: new Date(lastOutput).toISOString() });
    const quiet = Date.now() - lastOutput;
    if (quiet >= silenceMs && Date.now() - reported >= silenceMs) {
      reported = Date.now();
      const minutes = (ms) => Math.round(ms / 60_000);
      process.stderr.write(`gate: no output from "${command.join(' ')}" for ${minutes(quiet)} min; it has held the gate lock for ${minutes(Date.now() - started)} min (pid ${child.pid}).\n`);
    }
  }, Math.min(30_000, silenceMs / 2));
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    clearInterval(watch);
    await endGroup(child.pid, { signal });
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => void stop(signal));
  const code = await new Promise((resolve) => {
    child.once('error', () => resolve(127));
    child.once('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 128 : 1)));
  });
  clearInterval(watch);
  // Whatever the command left behind in its group ends with it, before the lock goes.
  await endGroup(child.pid, { graceMs: 5_000 });
  process.exitCode = code;
}

async function main(argv) {
  const exclusiveIndex = argv.indexOf('--exclusive');
  if (exclusiveIndex >= 0) {
    const rest = argv.slice(exclusiveIndex + 1);
    return exclusive(rest[0] === '--' ? rest.slice(1) : rest);
  }
  const baseIndex = argv.indexOf('--base');
  const base = mergeBase(baseIndex >= 0 ? argv[baseIndex + 1] : undefined);
  const cores = os.availableParallelism();
  fs.mkdirSync(OUT, { recursive: true });
  let lanes = fullLanes({ base, cores });
  let notes = [];
  if (argv.includes('--changed')) {
    const changes = changedFiles(base);
    const { full, code, docs } = classifyChanges(changes, { references: pathReferences });
    if (full.length) {
      notes.push(`Selective mode runs the full gate, because of ${full.length} change${full.length === 1 ? '' : 's'}:`, ...full.map((reason) => `  ${reason}`));
    } else {
      lanes = selectiveLanes({ base, cores, code });
      notes.push(code.length === 0
        ? `Selective mode: only ${docs.length} doc${docs.length === 1 ? '' : 's'} changed, which no test reads. This is their whole gate.`
        : `Selective mode: ${code.length} changed module${code.length === 1 ? '' : 's'}, ${docs.length} doc${docs.length === 1 ? '' : 's'}. The full gate still runs once at the end of the pull request.`);
    }
  }
  const steps = lanes.flat().filter((step) => !step.waitFor);
  const children = new Set();
  const release = await acquireGateLock();
  process.once('exit', release);
  // A stopped gate ends every step's process group, and waits for them, before the lock goes.
  let interrupted = false;
  const interrupt = async () => {
    if (interrupted) return;
    interrupted = true;
    await Promise.all([...children].map((child) => endGroup(child.pid)));
    process.exit(130);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => void interrupt());
  console.log(`Gate: ${steps.length} steps in ${lanes.length} lanes on ${cores} cores, load ${os.loadavg()[0].toFixed(1)}, whitespace against ${base.slice(0, 8)}. Logs in .local/gate/.`);
  for (const note of notes) console.log(note);
  const started = Date.now();
  // A run across a sleep is void, not failed: stop it, say so, and free the lock for the next.
  const clock = { wall: started, monotonic: performance.now() };
  const sleepWatch = setInterval(async () => {
    const slept = sleptMs(clock);
    if (slept < SLEEP_LIMIT_MS) return;
    clearInterval(sleepWatch);
    await Promise.all([...children].map((child) => endGroup(child.pid)));
    const text = `INVALID: this machine slept for about ${Math.round(slept / 1000)} s during the gate, so nothing was judged. Run the gate again.`;
    console.log(`\n${text}`);
    fs.writeFileSync(path.join(OUT, 'summary.txt'), `${text}\n`);
    fs.writeFileSync(path.join(OUT, 'report.json'), `${JSON.stringify({ passed: false, invalid: 'slept', sleptSeconds: Math.round(slept / 1000) }, null, 2)}\n`);
    process.exit(75);
  }, 5_000);
  // A lane may wait for a step of another lane to end, whatever its result.
  const ended = new Map(steps.filter((step) => step.name).map((step) => {
    let end;
    const promise = new Promise((resolve) => { end = resolve; });
    return [step.name, { promise, end }];
  }));
  const runLane = async (lane) => {
    const results = [];
    for (const step of lane) {
      if (step.waitFor) {
        await ended.get(step.waitFor)?.promise;
        continue;
      }
      const result = await runStep(step, children);
      ended.get(step.name)?.end();
      console.log(`${result.passed ? 'ok  ' : 'FAIL'} ${step.name} (${result.seconds.toFixed(1)} s)`);
      results.push(result);
    }
    return results;
  };
  const results = (await Promise.all(lanes.map(runLane))).flat();
  clearInterval(sleepWatch);
  const { text, passed } = summary(results, (Date.now() - started) / 1000, os.loadavg()[0]);
  console.log(`\n${[...notes, text].join('\n')}`);
  fs.writeFileSync(path.join(OUT, 'summary.txt'), `${text}\n`);
  fs.writeFileSync(path.join(OUT, 'report.json'), `${JSON.stringify({
    passed,
    seconds: (Date.now() - started) / 1000,
    steps: results.map(({ step, seconds, passed: ok, exitCode, counts, skippedFiles, problems, failures, log }) => ({
      name: step.name, passed: ok, exitCode, seconds, counts, skippedFiles, problems, failures, log: path.relative(ROOT, log)
    }))
  }, null, 2)}\n`);
  process.exitCode = passed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(process.argv.slice(2));
}
