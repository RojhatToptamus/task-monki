import { spawn } from 'node:child_process';
import { expect, it } from 'vitest';
import { joinedLine } from './ssh';

/** A program in place of `ssh`, once it runs. */
async function program(script: string) {
  const child = spawn(process.execPath, ['-e', `const fs = require('node:fs'); process.stderr.write('.'); ${script}`]);
  const ended = new Promise((resolve) => child.once('exit', () => resolve('ended')));
  await new Promise((resolve) => child.stderr.once('data', resolve));
  return { child, line: joinedLine(child), ended };
}

// Node's HTTP/2 session on a line that ends or fails can write to it once more, which ends main.
it.each<[string, string]>([
  ['the program ends', 'process.exit(0);'],
  // Node on Windows never closes the output that it began with.
  ...(process.platform === 'win32' ? [] : [['it closes its output and goes on', 'fs.closeSync(1); setTimeout(() => {}, 60_000);']] as Array<[string, string]>),
  ['it is killed while bytes wait', 'process.kill(process.pid, "SIGKILL");']
])('says only that the line is closed: %s', async (_how, script) => {
  const { child, line } = await program(script);
  const events: string[] = [];
  for (const event of ['end', 'error', 'finish']) line.on(event, () => events.push(event));
  line.resume();
  line.write(Buffer.alloc(8_000_000), () => undefined);
  await new Promise((resolve) => line.once('close', resolve));
  child.kill('SIGKILL');
  expect(events).toEqual([]);
});

it.each([
  ['its output waits', 'process.stdout.write(Buffer.alloc(1_000_000), () => process.exit(0));'],
  ['it reads on', 'process.stdin.resume().on("end", () => process.exit(0));']
])('lets the program end once the session closed the line: %s', async (_how, script) => {
  const { line, ended } = await program(script);
  line.destroy();
  await ended;
}, 5_000);

// As `ssh` does when the server's side is over: it takes no more, and still has output to give.
it.skipIf(process.platform === 'win32')('lets the program end when it takes no more input and a write fails', async () => {
  const child = spawn('sh', ['-c', 'exec <&-; echo >&2; sleep 0.3; head -c 1000000 /dev/zero']);
  const ended = new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve) => child.stderr.once('data', resolve));
  const line = joinedLine(child);
  // The session does not read while it writes.
  line.write('a frame', () => line.resume());
  await ended;
}, 5_000);
