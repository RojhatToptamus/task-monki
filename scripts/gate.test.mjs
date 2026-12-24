import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { ALL_BUT_SYSTEM_TESTS, SYSTEM_TESTS, UNOWNED_GRACE_MS, acquireGateLock, classifyChanges, judge, pathReferences, summary } from './gate.mjs';

const testStep = { name: 'test', report: '/report.json' };
const passingReport = { success: true, numFailedTests: 0, numFailedTestSuites: 0, numTotalTestSuites: 3, testResults: [] };

describe('the local gate', () => {
  it('fails a test step that exits 0 without a report, with no file run, or with a failure in its report', () => {
    const missing = judge(testStep, 0, () => {
      throw new Error('ENOENT');
    });
    expect(missing).toMatchObject({ passed: false, problems: ['no test report'] });

    const empty = judge(testStep, 0, () => ({ ...passingReport, numTotalTestSuites: 0 }));
    expect(empty).toMatchObject({ passed: false, problems: ['no test file ran'] });

    const failing = judge(testStep, 0, () => ({
      ...passingReport,
      success: false,
      numFailedTests: 1,
      testResults: [{
        name: `${process.cwd()}/src/a.test.ts`,
        status: 'failed',
        assertionResults: [{ status: 'failed', fullName: 'a works', failureMessages: ['Error: Test timed out in 5000ms.\n at x'] }]
      }]
    }), process.cwd());
    expect(failing.passed).toBe(false);
    expect(failing.failures).toEqual(['src/a.test.ts > a works: Error: Test timed out in 5000ms.']);

    expect(judge(testStep, 0, () => ({ ...passingReport, numPassedTests: 7, numPendingTests: 1 }))).toEqual({
      passed: true, exitCode: 0, problems: [], failures: [], counts: { passed: 7, failed: 0, skipped: 1, files: 3 }, skippedFiles: []
    });
  });

  it('lists every failed step with its log, not only the first', () => {
    const results = [
      { step: { name: 'typecheck' }, log: '/x/typecheck.log', seconds: 12, passed: false, problems: ['exit code 2'], failures: [] },
      { step: { name: 'test' }, log: '/x/test.log', seconds: 90, passed: false, problems: ['exit code 1'], failures: ['src/a.test.ts > a works'] },
      { step: { name: 'build' }, log: '/x/build.log', seconds: 7, passed: true, problems: [], failures: [] }
    ];
    const { text, passed } = summary(results, 95);
    expect(passed).toBe(false);
    expect(text).toContain('1 of 3 steps passed');
    expect(text).toContain('FAILED typecheck: exit code 2');
    expect(text).toContain('FAILED test: exit code 1');
    expect(text).toContain('src/a.test.ts > a works');
  });
});

describe('the gate lock', () => {
  it('waits for a live gate and takes over a lock whose process is gone', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-monki-gate-lock-test-'));
    try {
      const directory = path.join(root, 'lock');
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'owner.json'), JSON.stringify({ pid: 2 ** 22 + 7, cwd: '/gone' }));
      const release = await acquireGateLock(directory, { log: () => undefined });
      expect(JSON.parse(fs.readFileSync(path.join(directory, 'owner.json'), 'utf8')).pid).toBe(process.pid);

      const waits = [];
      const second = acquireGateLock(directory, {
        log: () => undefined,
        wait: async (ms) => {
          waits.push(ms);
          release();
        }
      });
      const releaseSecond = await second;
      expect(waits).toEqual([2000]);
      releaseSecond();
      expect(fs.existsSync(directory)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // A gate stopped while it frees the lock leaves the folder without its record. Never taken over, it
  // would hold every gate on the machine until someone removes the folder by hand.
  it('takes over a folder with no owner record once it is older than a lock still being made', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-monki-gate-lock-test-'));
    try {
      const directory = path.join(root, 'lock');
      fs.mkdirSync(directory);
      const waits = [];
      const release = await acquireGateLock(directory, {
        log: () => undefined,
        wait: async (ms) => {
          waits.push(ms);
          if (waits.length > 1) throw new Error('Still waiting for a lock no one holds.');
          // The folder stays without a record past the grace period.
          const past = new Date(Date.now() - UNOWNED_GRACE_MS - 1_000);
          fs.utimesSync(directory, past, past);
        }
      });
      // A fresh folder is waited for once: its maker may be about to write the record.
      expect(waits).toEqual([2000]);
      expect(JSON.parse(fs.readFileSync(path.join(directory, 'owner.json'), 'utf8')).pid).toBe(process.pid);
      release.update({ command: 'npm test' });
      expect(fs.readdirSync(directory)).toEqual(['owner.json']);
      release();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('selective mode', () => {
  it('runs the full suite for any change no import leads a test to, and related tests for the rest', () => {
    const started = new Set(['src/core/process/owned-process-launcher.mjs']);
    const references = (file) => (started.has(file) ? ['src/core/process/ownedProcess.test.ts'] : []);
    const result = classifyChanges([
      { path: 'src/renderer/model/prStatus.ts', deleted: false },
      { path: 'src/core/process/owned-process-launcher.mjs', deleted: false },
      { path: 'resources/design-skills/pack/SKILL.md', deleted: false },
      { path: 'src/testSupport/taskMonkiScenario.ts', deleted: false },
      { path: 'package-lock.json', deleted: false },
      { path: 'src/core/old.ts', deleted: true },
      { path: 'docs/PRODUCT_WORKFLOW.md', deleted: false }
    ], { references });
    expect(result.code).toEqual(['src/renderer/model/prStatus.ts']);
    expect(result.docs).toEqual(['docs/PRODUCT_WORKFLOW.md']);
    expect(result.full.map((reason) => reason.split(':')[0])).toEqual([
      'src/core/process/owned-process-launcher.mjs',
      'resources/design-skills/pack/SKILL.md',
      'src/testSupport/taskMonkiScenario.ts',
      'package-lock.json',
      'src/core/old.ts'
    ]);
  });

  // Vitest's related mode finds no test for this file: the tests start it as a process.
  it('finds the tests that start a program by path in this repository', () => {
    expect(pathReferences('src/core/process/owned-process-launcher.mjs')).toContain('src/core/process/ownedProcess.test.ts');
    expect(pathReferences('src/renderer/model/prStatus.ts')).toEqual([]);
  });
});

describe('the main suite in two steps', () => {
  const listed = (...args) => {
    const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', ...args], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    return result.stdout.split('\n').filter(Boolean);
  };

  it('runs every file npm test runs exactly once, the system test files in their own step', () => {
    const all = listed();
    const rest = listed('--exclude', SYSTEM_TESTS);
    const system = listed('--exclude', ALL_BUT_SYSTEM_TESTS);
    expect(system.length).toBeGreaterThan(0);
    expect(system.every((file) => file.includes('.system.test.'))).toBe(true);
    expect(rest.filter((file) => system.includes(file))).toEqual([]);
    expect([...rest, ...system].sort()).toEqual([...all].sort());
  }, 60_000);

  it('names a file whose every test skipped, so a skipped check does not read as a pass', () => {
    const report = {
      success: true, numPassedTests: 0, numPendingTests: 2, numFailedTests: 0, numFailedTestSuites: 0, numTotalTestSuites: 1,
      testResults: [{ name: `${process.cwd()}/src/a.system.test.ts`, status: 'passed',
        assertionResults: [{ status: 'skipped' }, { status: 'pending' }] }]
    };
    const result = { step: { name: 'test:system' }, log: '/x/test-system.log', seconds: 1, ...judge({ name: 'test:system', report: '/r.json' }, 0, () => report) };
    expect(result.passed).toBe(true);
    expect(summary([result], 1).text).toContain('Skipped in test:system: src/a.system.test.ts');
  });
});

describe('a gate across a sleep', () => {
  it('reads a wall-clock jump the monotonic clock did not make as sleep, and steady running as none', async () => {
    const { sleptMs } = await import('./gate.mjs');
    const start = { wall: 1_000_000, monotonic: 500 };
    expect(sleptMs(start, { wall: 1_000_000 + 600_000, monotonic: 500 + 600_000 })).toBe(0);
    expect(sleptMs(start, { wall: 1_000_000 + 18_000_000, monotonic: 500 + 60_000 })).toBe(17_940_000);
  });
});

// An exclusive run ends its command's process group, which Windows does not have.
describe.skipIf(process.platform === 'win32')('an exclusive run', () => {
  const GATE = path.join(process.cwd(), 'scripts/gate.mjs');
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  };
  const until = async (condition, ms = 15_000) => {
    for (const end = Date.now() + ms; !condition(); ) {
      if (Date.now() > end) throw new Error('Condition not reached in time.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  // A command with a child of its own, which writes both pids, then waits or exits.
  const command = (pids, exit) => ['node', '-e', `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid);
${exit ? 'process.exit(0);' : 'setInterval(() => {}, 1000);'}`];
  const lock = () => path.join(os.tmpdir(), 'task-monki-gate.lock');

  it('ends the command and everything it started before it frees the lock, when it is stopped', async () => {
    const pids = path.join(os.tmpdir(), 'pids-stopped');
    const gate = spawn(process.execPath, [GATE, '--exclusive', '--', ...command(pids, false)], { stdio: 'ignore' });
    await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').includes(' '));
    const [run, child] = fs.readFileSync(pids, 'utf8').split(' ').map(Number);
    expect(fs.existsSync(lock())).toBe(true);
    const exited = new Promise((resolve) => gate.once('exit', resolve));
    gate.kill('SIGTERM');
    await exited;
    expect([alive(run), alive(child), fs.existsSync(lock())]).toEqual([false, false, false]);
    fs.rmSync(pids, { force: true });
  }, 30_000);

  it('leaves nothing the command started running once the command ends', async () => {
    const pids = path.join(os.tmpdir(), 'pids-ended');
    const result = spawnSync(process.execPath, [GATE, '--exclusive', '--', ...command(pids, true)], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    const [, child] = fs.readFileSync(pids, 'utf8').split(' ').map(Number);
    await until(() => !alive(child), 2_000);
    expect(fs.existsSync(lock())).toBe(false);
    fs.rmSync(pids, { force: true });
  }, 30_000);

  it('says when the command has written nothing for a while, and how long it has held the lock', () => {
    const result = spawnSync(process.execPath, [GATE, '--exclusive', '--', 'node', '-e', 'console.log("started"); setTimeout(() => {}, 2500)'], {
      encoding: 'utf8', env: { ...process.env, TASK_MONKI_GATE_SILENCE_MS: '1000' }
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('started');
    expect(result.stderr).toMatch(/no output from "node -e .*" for \d+ min; it has held the gate lock for \d+ min/u);
  }, 30_000);
});
