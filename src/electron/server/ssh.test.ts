import { spawn } from 'node:child_process';
import { expect, it } from 'vitest';
import { joinedLine } from './ssh';

// Node's HTTP/2 session on a line that ends or fails can write to it once more, which ends main.
it.each([
  ['the program ends after its last words', 'process.stdout.write("last words", () => process.exit(0));'],
  ['it closes its output and goes on', 'require("node:fs").writeSync(1, "last words"); require("node:fs").closeSync(1); setTimeout(() => {}, 60_000);'],
  ['it is killed while bytes wait', 'process.stdout.write("last words", () => process.kill(process.pid, "SIGKILL"));']
])('says only that the line is closed, after all that came: %s', async (_how, script) => {
  const child = spawn(process.execPath, ['-e', script]);
  child.stdin.on('error', () => undefined);
  const line = joinedLine(child);
  const events: string[] = [];
  for (const event of ['end', 'error', 'finish']) line.on(event, () => events.push(event));
  let words = '';
  line.on('data', (chunk) => { words += chunk; });
  line.write(Buffer.alloc(8_000_000), () => undefined);
  await new Promise((resolve) => line.once('close', resolve));
  child.kill('SIGKILL');
  expect({ words, events }).toEqual({ words: 'last words', events: [] });
});
