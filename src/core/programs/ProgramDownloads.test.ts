import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { ProgramDownloads, type ProgramList } from './ProgramDownloads';
import programs from './programs.json';

const run = promisify(execFile);
const AGENT = 'agent';

/** One small program as its maker serves it: an archive with one folder, and a server that takes ranges. */
async function fixture() {
  const directory = await testDirectory('task-monki-programs-');
  await fs.mkdir(path.join(directory, 'made', 'package', 'bin'), { recursive: true });
  await fs.writeFile(path.join(directory, 'made', 'package', 'bin', 'codex'), 'program '.repeat(500));
  await run('tar', ['-czf', 'archive.tgz', '-C', 'made', 'package'], { cwd: directory });
  const archive = await fs.readFile(path.join(directory, 'archive.tgz'));
  const root = path.join(directory, 'programs');
  const list = {
    codex: {
      version: '2.0.0',
      files: { any: { url: 'https://programs.test/codex.tgz', integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`, size: archive.length, unpackedSize: 4000, entry: 'bin/codex' } }
    }
  } as Partial<ProgramList> as ProgramList;
  const ranges: Array<string | null> = [];
  /** `body`: what the server sends, from the asked byte on, in place of the whole archive. */
  const open = (body: (from: number) => BodyInit = (from) => new Uint8Array(archive.subarray(from))) => {
    const downloads = new ProgramDownloads({
      root, list,
      fetch: vi.fn(async (_url, init) => {
        const range = new Headers(init?.headers).get('range');
        ranges.push(range);
        const from = Number(/^bytes=(\d+)-$/u.exec(range ?? '')?.[1] ?? 0);
        return new Response(body(from), range ? { status: 206, headers: { 'content-range': `bytes ${from}-${archive.length - 1}/${archive.length}` } } : { status: 200 });
      })
    });
    downloads.needs(AGENT, ['codex']);
    return downloads;
  };
  return { root, archive, ranges, open };
}

/** Sends `first`, then nothing until the request is stopped. */
function stalled(first: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(first)) });
}

describe('program downloads', () => {
  it('keeps what a stopped download has, goes on from there, and shows the program only once it is whole', async () => {
    const { root, archive, ranges, open } = await fixture();
    const half = Math.floor(archive.length / 2);
    const stopped = open(() => stalled(archive.subarray(0, half)));
    const partial = async () => (await fs.readdir(path.join(root, '.partial'))).map((name) => path.join(root, '.partial', name));
    const ended = stopped.download(AGENT).catch((error: unknown) => error);
    await vi.waitFor(async () => expect((await fs.stat((await partial())[0]!)).size).toBe(half));
    expect(stopped.state(AGENT)).toMatchObject({ percent: expect.any(Number) });
    await stopped.cancel(AGENT);
    expect(await ended).toBeInstanceOf(Error);
    // A cancel is no failure, and nothing can be started yet.
    expect(stopped.state(AGENT)).toEqual({ bytes: archive.length, diskBytes: archive.length + 4000 });
    expect(stopped.entry('codex')).toBeUndefined();

    const resumed = open();
    await resumed.clean();
    // It is under way until the agent runs on it, so nobody reads the agent's state too early.
    await resumed.download(AGENT, async () => {
      expect(resumed.entry('codex')).toBeDefined();
      expect(resumed.state(AGENT)).toMatchObject({ percent: expect.any(Number) });
    });
    expect(ranges).toEqual([null, `bytes=${half}-`]);
    expect(resumed.state(AGENT)).toBeUndefined();
    expect(await fs.readFile(resumed.entry('codex')!, 'utf8')).toContain('program');
    expect(await partial()).toEqual([]);
  });

  it.each([
    ['another file', (archive: Buffer) => new Uint8Array(archive.length)],
    ['a larger file', (archive: Buffer) => new Uint8Array(Buffer.concat([archive, archive]))]
  ])('never unpacks %s than the listed one, and starts again from nothing', async (_name, body) => {
    const { root, archive, ranges, open } = await fixture();
    const wrong = open(() => body(archive));
    await expect(wrong.download(AGENT)).rejects.toThrow();
    expect(wrong.state(AGENT)).toMatchObject({ error: 'FAILED' });
    expect(wrong.entry('codex')).toBeUndefined();
    await expect(fs.readdir(path.join(root, 'codex'))).rejects.toThrow();

    const right = open();
    await right.download(AGENT);
    expect(ranges.at(-1)).toBeNull();
    expect(right.entry('codex')).toBeDefined();
  });

  it.each(['zst', 'exe', 'tar.gz'])('takes a program that its maker serves with no folder around it (.%s)', async (ending) => {
    const directory = await testDirectory('task-monki-programs-');
    const program = 'program '.repeat(500);
    await fs.writeFile(path.join(directory, 'agent'), program);
    await run('tar', ['-czf', 'archive.tar.gz', 'agent'], { cwd: directory });
    const made = ending === 'zst' ? zstdCompressSync(Buffer.from(program)) : await fs.readFile(path.join(directory, ending === 'exe' ? 'agent' : 'archive.tar.gz'));
    const file = { url: `https://programs.test/agent.${ending}`, integrity: `sha512-${createHash('sha512').update(made).digest('base64')}`, size: made.length, unpackedSize: 4000, entry: 'agent', flat: ending === 'tar.gz' };
    const downloads = new ProgramDownloads({
      root: path.join(directory, 'programs'),
      list: { grok: { version: '2.0.0', files: { any: file } } } as Partial<ProgramList> as ProgramList,
      fetch: async () => new Response(new Uint8Array(made))
    });
    downloads.needs(AGENT, ['grok']);
    await downloads.download(AGENT);
    expect(await fs.readFile(downloads.entry('grok')!, 'utf8')).toBe(program);
    expect(await fs.readdir(path.join(directory, 'programs', '.partial'))).toEqual([]);
  });

  it('removes what a crash left half unpacked, and earlier versions, as the app starts', async () => {
    const { root, open } = await fixture();
    const downloads = open();
    await downloads.download(AGENT);
    await fs.mkdir(path.join(root, 'codex', '1.0.0'));
    await fs.mkdir(path.join(root, '.partial', 'left.unpacking'));
    await downloads.clean();
    expect(await fs.readdir(path.join(root, 'codex'))).toEqual(['2.0.0']);
    expect(await fs.readdir(path.join(root, '.partial'))).toEqual([]);
  });

  // `npm run generate:programs` writes the list. A dependency raised without it would ship a list of the old programs.
  it('lists the packages that package-lock.json pins, each from an HTTPS address', async () => {
    const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf8')).packages as Record<string, { version: string; resolved: string; integrity: string }>;
    const locked = new Map(Object.values(lock).map((entry) => [entry.resolved, entry.integrity]));
    expect(programs.codex.version).toBe(lock['node_modules/@openai/codex']!.version);
    expect(programs['claude-agent-sdk'].version).toBe(lock['node_modules/@anthropic-ai/claude-agent-sdk']!.version);
    for (const name of ['codex', 'claude-agent-sdk', 'claude-code', 'koffi-linux-x64', 'koffi-linux-arm64'] as const) {
      for (const file of Object.values(programs[name].files)) expect(locked.get(file.url)).toBe(file.integrity);
    }
    for (const { files } of Object.values(programs)) {
      for (const file of Object.values(files)) expect(file).toMatchObject({ url: expect.stringMatching(/^https:/u), size: expect.any(Number), unpackedSize: expect.any(Number) });
    }
  });
});
