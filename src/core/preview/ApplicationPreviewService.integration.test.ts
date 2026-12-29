import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach,expect,it,vi } from 'vitest';
import { parsePreviewSpec, type PreviewSpec } from 'previewhost';
import type { WorktreeRecord } from '../../shared/contracts';
import { previewKey } from './ApplicationPreviewConfiguration';
import { ApplicationPreviewService } from './ApplicationPreviewService';
import { testPreviewHostLaunch } from '../../testSupport/serviceExecutables';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(hooks: Partial<ConstructorParameters<typeof ApplicationPreviewService>[0]> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-application-'));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile');
  const service = new ApplicationPreviewService({ root: profile, launch: testPreviewHostLaunch(), ...hooks });
  await service.init();
  cleanup.push(() => service.close());
  async function worktree(content: string, repositoryId: string = randomUUID()): Promise<WorktreeRecord> {
    const id = randomUUID();
    const source = path.join(root, `worktree ${id}`);
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'content.txt'), content);
    await fs.writeFile(path.join(source, 'server.cjs'), `const fs=require('fs');
      console.log('started',process.env.TOKEN??'no token');
      require('http').createServer((q,r)=>r.end(fs.readFileSync('content.txt'))).listen(Number(process.env.PORT),'127.0.0.1');`);
    await fs.writeFile(path.join(source, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'] }));
    return { id, taskId: randomUUID(), iterationId: randomUUID(), repositoryId, ownership: 'MANAGED', worktreePath: source, branchName: 'test', baseSha: 'a'.repeat(40), status: 'PRESENT', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  }
  async function approveAndWait(tree: WorktreeRecord, id: string) {
    await expect.poll(async () => (await service.read(tree)).approval?.attemptId).toBe(id);
    await service.approve(tree, id);
    const result = await (await service.host()).wait(service.name(tree), id);
    expect(result.state, JSON.stringify(result)).toBe('ready');
    return result;
  }
  return { service, worktree, approveAndWait, host: () => service.host() };
}

it('runs live independent worktrees only after exact approval and preserves the serving app on failed or canceled replacement', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const a = await worktree('first');
  const b = await worktree('neighbor');
  const pendingA = await service.start(a);
  expect(pendingA.projectDirectory).toBe(await fs.realpath(a.worktreePath));
  const pendingB = await service.start(b);
  expect(pendingA.status?.active).toBeUndefined();
  await expect(service.approve(b, pendingA.status!.candidate!.id)).rejects.toThrow('no longer current');
  const readyA = await approveAndWait(a, pendingA.status!.candidate!.id);
  const readyB = await approveAndWait(b, pendingB.status!.candidate!.id);
  await fs.writeFile(path.join(a.worktreePath, 'content.txt'), 'unstaged change');
  expect(await (await fetch(readyA.url!)).text()).toBe('unstaged change');
  const canceled = await service.start(a);
  await (await host()).cancel(service.name(a), canceled.status!.candidate!.id);
  expect(await (await fetch(readyA.url!)).text()).toBe('unstaged change');
  await fs.writeFile(path.join(a.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, '-e', 'process.exit(2)'] }));
  const failure = await service.start(a);
  const failedId = failure.status!.candidate!.id;
  await expect.poll(async () => (await service.read(a)).approval?.attemptId).toBe(failedId);
  await service.approve(a, failedId);
  expect((await (await host()).wait(service.name(a), failedId)).state).toBe('failed');
  expect((await service.read(a)).status?.active?.id).toBe(readyA.id);
  await service.retireWorktree(a);
  await expect(fetch(readyA.url!)).rejects.toThrow();
  expect(await (await fetch(readyB.url!)).text()).toBe('neighbor');
}, 30_000);

// Previewhost keeps at most 32 source roots until a worktree retires. A read that kept the root it
// allowed would leave a later start BUSY, and a read that allowed none could not say what a run needs
// before its first start.
it('describes a run before its first start, prerequisites included, and leaves Previewhost\'s source roots as they were', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const before = await (await host()).sourceRoots();
  const trees: WorktreeRecord[] = [];
  for (let index = 0; index < 33; index += 1) trees.push(await worktree(`tree ${index}`));
  // One names a tool this machine lacks: its read says so before anything runs.
  await fs.writeFile(path.join(trees[0]!.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: ['task-monki-missing-tool'] }));
  for (const tree of trees) {
    const read = await service.read(tree);
    expect(read.configurationError, tree.worktreePath).toBeUndefined();
    expect(read.requirements?.description?.spec, tree.worktreePath).toMatchObject({ type: 'command' });
  }
  expect((await service.read(trees[0]!)).requirements?.description?.prerequisites).toEqual([
    expect.objectContaining({ requirement: 'executable', status: 'missing' })
  ]);
  expect(await (await host()).sourceRoots()).toEqual(before);
  // Reads beside a start never take back the root it just took, nor lose it themselves.
  const last = trees.at(-1)!;
  const [started, ...reads] = await Promise.all([service.start(last), service.read(last), service.read(last)]);
  for (const read of reads) expect(read.configurationError).toBeUndefined();
  await approveAndWait(last, started.status!.candidate!.id);
}, 60_000);

// A read that used another read's passing root without waiting would lose it in the middle of its
// own inspection: its snapshot would read "Configuration needs attention" and hold Start until the
// next read.
it('describes a run to a read beside another read\'s passing grant, which releases its root only after', async () => {
  const { service, worktree, host } = await fixture();
  const tree = await worktree('read beside read');
  const before = await (await host()).sourceRoots();
  const runtime = await host();
  const inspect = runtime.inspect.bind(runtime);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let secondStarted!: () => void;
  const second = new Promise<void>((resolve) => { secondStarted = resolve; });
  let firstDone = false;
  let calls = 0;
  // The first read's inspection lasts until the second read has looked at Previewhost's roots; the
  // second's starts once the first has ended and released what it allowed.
  vi.spyOn(runtime, 'inspect').mockImplementation(async (spec) => {
    calls += 1;
    if (calls === 1) {
      await second;
      await pause(100);
      try {
        return await inspect(spec);
      } finally {
        firstDone = true;
      }
    }
    await vi.waitFor(() => expect(firstDone).toBe(true));
    await pause(100);
    return inspect(spec);
  });
  const first = service.read(tree);
  await vi.waitFor(async () => expect(await runtime.sourceRoots()).toHaveLength(before.length + 1));
  const reading = service.read(tree);
  secondStarted();
  for (const read of await Promise.all([first, reading])) {
    expect(read.configurationError).toBeUndefined();
    expect(read.requirements?.description?.spec).toMatchObject({ type: 'command' });
  }
  expect(await runtime.sourceRoots()).toEqual(before);
});

it('announces an approval once it can be read, and when an approved attempt is serving or has failed', async () => {
  const changes: string[] = [];
  const { service, worktree, approveAndWait } = await fixture({
    onApproval: async (name) => { changes.push(service.hasPendingApproval(name) ? 'approval' : 'approval too early'); },
    onSettled: async (name) => { changes.push(`settled ${name}`); }
  });
  const tree = await worktree('first');
  const name = service.name(tree);
  await approveAndWait(tree, (await service.start(tree)).status!.candidate!.id);
  await expect.poll(() => changes).toEqual(['approval', `settled ${name}`]);

  await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, '-e', 'process.exit(2)'] }));
  const failedId = (await service.start(tree)).status!.candidate!.id;
  await expect.poll(async () => (await service.read(tree)).approval?.attemptId).toBe(failedId);
  await service.approve(tree, failedId);
  await expect.poll(() => changes).toEqual(['approval', `settled ${name}`, 'approval', `settled ${name}`]);
}, 30_000);

it('keeps synthetic values out of observations and logs and requires each worktree binding approval', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const password = 'SYNTHETIC_test_password';
  const secret = 'SYNTHETIC_test_secret_12345';
  await service.secrets.unlock({ password, confirmation: password, create: true });
  await service.secrets.create({ id: 'test/dev/token', value: secret });
  await expect(service.secrets.create({ id: 'test/dev/token', value: 'duplicate' })).rejects.toThrow(/already exists|changed/);
  for (const tree of [await worktree('one'), await worktree('two')]) {
    await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], env: { TOKEN: { secret: 'test/dev/token' } } }));
    const pending = await service.start(tree);
    const id = pending.status!.candidate!.id;
    await expect.poll(async () => (await service.read(tree)).approval?.attemptId).toBe(id);
    expect(JSON.stringify(await service.read(tree))).not.toContain(secret);
    expect((await (await host()).logs(service.name(tree), id)).text).not.toContain('started');
    await approveAndWait(tree, id);
    const logs = await (await host()).logs(service.name(tree), id);
    expect(logs.text).not.toContain(secret);
    expect(JSON.stringify(await service.secrets.list())).not.toContain(secret);
  }
  const replacement = 'SYNTHETIC_replacement_secret_with_at_least_32_characters';
  expect(await service.secrets.update({ id: 'test/dev/token', value: replacement })).toBe(true);
  const replaced = await worktree('replacement');
  await fs.writeFile(path.join(replaced.worktreePath, 'preview.yaml'), JSON.stringify({
    name: 'app', type: 'environment', primary: 'web', services: {
      check: { type: 'job', cwd: '.', command: [process.execPath, '-e',
        `if (process.env.TOKEN !== ${JSON.stringify(replacement)}) process.exit(1)`], env: { TOKEN: { secret: 'test/dev/token' } } },
      web: { type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], dependsOn: ['check'] }
    }
  }));
  const updated = await service.start(replaced);
  await approveAndWait(replaced, updated.status!.candidate!.id);
  await service.secrets.remove({ id: 'test/dev/token' });
  await service.secrets.lock();
}, 30_000);

it('keeps serving during a file conflict and starts the explicitly selected file after cleanup', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const tree = await worktree('retained application');
  const pending = await service.start(tree);
  const ready = await approveAndWait(tree, pending.status!.candidate!.id);
  await fs.copyFile(path.join(tree.worktreePath, 'preview.yaml'), path.join(tree.worktreePath, 'preview.yml'));
  await expect(service.read(tree)).resolves.toMatchObject({
    hasConfigurationFile: true,
    status: { active: { id: ready.id, state: 'ready' } }
  });
  await expect(service.start(tree)).rejects.toThrow('Both preview.yaml and preview.yml exist');
  expect(await (await fetch(ready.url!)).text()).toBe('retained application');
  await (await host()).stop(service.name(tree));
  await expect(fetch(ready.url!)).rejects.toThrow();
  const conflict = await service.readFile(tree);
  await service.chooseFile(tree, 'preview.yaml', conflict.files!);
  const restarted = await service.start(tree);
  const restored = await approveAndWait(tree, restarted.status!.candidate!.id);
  expect(await (await fetch(restored.url!)).text()).toBe('retained application');
  await service.retireWorktree(tree);
  await expect(fetch(restored.url!)).rejects.toThrow();
  expect((await service.read(tree)).status).toBeUndefined();
}, 30_000);

it('blocks worktree deletion while another application consumes its source', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const source = await worktree('shared backend');
  const consumer = await worktree('consumer');
  await (await host()).allowSources([source.worktreePath], new AbortController().signal);
  await fs.writeFile(path.join(consumer.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: source.worktreePath, command: [process.execPath, 'server.cjs'] }));
  const pending = await service.start(consumer);
  const ready = await approveAndWait(consumer, pending.status!.candidate!.id);
  await expect(service.retireWorktree(source)).rejects.toThrow(/source.*in use|uses this source/i);
  expect(await (await fetch(ready.url!)).text()).toBe('shared backend');
  await (await host()).stop(service.name(consumer));
  await service.retireWorktree(source);
  expect(await (await host()).sourceRoots()).not.toContain(await fs.realpath(source.worktreePath));
});

it('saves a detected first-time configuration without starting or overwriting files', async () => {
  const { service, worktree, approveAndWait } = await fixture();
  const tree = await worktree('first setup');
  await fs.unlink(path.join(tree.worktreePath, 'preview.yaml'));
  await fs.writeFile(path.join(tree.worktreePath, 'index.html'), 'first setup');
  expect((await service.inspectSetup(tree)).recommendations).toMatchObject([{ type: 'static', directory: '.' }]);
  const text = 'name: application\ntype: static\ndirectory: .\n';
  const saved = await service.saveFile(tree, undefined, text);
  expect(saved.hasConfigurationFile).toBe(true);
  expect(saved.status).toBeUndefined();
  expect(saved.approval).toBeUndefined();
  const original = await fs.readFile(path.join(tree.worktreePath, 'preview.yaml'), 'utf8');
  expect(original).not.toContain(service.name(tree));
  await expect(service.saveFile(tree, undefined, text)).rejects.toThrow(/already exists|changed/);
  expect(await fs.readFile(path.join(tree.worktreePath, 'preview.yaml'), 'utf8')).toBe(original);
  const pending = await service.start(tree);
  const ready = await approveAndWait(tree, pending.status!.candidate!.id);
  expect(await (await fetch(ready.url!)).text()).toBe('first setup');
});

it('blocks approval for the exact missing secret and saving its value does not approve execution', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const tree = await worktree('secret recovery');
  await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], env: { TOKEN: { secret: 'project/dev/exact-token' } } }));
  const pending = await service.start(tree);
  const id = pending.status!.candidate!.id;
  await expect.poll(async () => (await service.read(tree)).approval?.attemptId).toBe(id);
  await expect(service.approve(tree, id)).rejects.toThrow('project/dev/exact-token');
  const password = 'SYNTHETIC_new_storage';
  await service.secrets.unlock({ password, confirmation: password, create: true });
  expect((await service.read(tree)).approval?.secrets).toEqual([{ id: 'project/dev/exact-token', selected: false, bindings: [{ key: 'TOKEN' }], availability: 'missing' }]);
  await expect(service.approve(tree, id)).rejects.toThrow('missing');
  await service.secrets.create({ id: 'project/dev/exact-token', value: 'SYNTHETIC_private_value' });
  const recovered = await service.read(tree);
  expect(recovered.approval?.attemptId).toBe(id);
  expect(recovered.approval?.secrets[0].availability).toBe('available');
  expect(recovered.status?.active).toBeUndefined();
  expect((await (await host()).logs(service.name(tree), id)).text).not.toContain('started');
  await approveAndWait(tree, id);
});

it('identifies initial external sources and grants access only to an exact explicit connection', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const tree = await worktree('main');
  const external = await worktree('external');
  const unrelated = await worktree('unrelated');
  await fs.writeFile(path.join(external.worktreePath, 'index.html'), 'connected external');
  await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'environment', primary: 'web', services: { web: { type: 'static', directory: external.worktreePath } } }));
  const root = await fs.realpath(external.worktreePath);
  expect((await service.read(tree)).fileSources).toMatchObject([{ service: 'web', directory: external.worktreePath, connected: false }]);
  const before = await (await host()).sourceRoots();
  const input = { taskId: tree.taskId, service: 'web', directory: root, expected: { active: null, candidate: null, latest: null } };
  await expect(service.connectSource(tree, { ...input, directory: unrelated.worktreePath })).rejects.toThrow('configuration changed');
  expect(await (await host()).sourceRoots()).toEqual(before);
  const connected = await service.connectSource(tree, input);
  expect(connected.fileSources?.[0].connected).toBe(true);
  expect(connected.status).toBeUndefined();
  expect(connected.approval).toBeUndefined();
  const pending = await service.start(tree);
  const ready = await approveAndWait(tree, pending.status!.candidate!.id);
  expect(await (await fetch(ready.url!)).text()).toBe('connected external');
});

it('does not recommend an incomplete command for a fresh dependency-based project', async () => {
  const { service, worktree } = await fixture();
  const tree = await worktree('fresh Next.js project');
  await fs.unlink(path.join(tree.worktreePath, 'preview.yaml'));
  await fs.writeFile(path.join(tree.worktreePath, 'package.json'), JSON.stringify({ scripts: { dev: 'next dev --experimental-https -p 8000' } }));
  await fs.mkdir(path.join(tree.worktreePath, 'web'));
  await fs.writeFile(path.join(tree.worktreePath, 'web/index.html'), '<div id=app></div>');
  expect((await service.inspectSetup(tree)).recommendations).toEqual([]);
  await fs.writeFile(path.join(tree.worktreePath, 'package.json'), '{invalid');
  expect((await service.inspectSetup(tree)).recommendations).toEqual([]);
  await expect(fs.access(path.join(tree.worktreePath, 'preview.yaml'))).rejects.toThrow();
});

it('reviews live-folder jobs before stopping and consumes approval only for the captured restart specification', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const tree = await worktree('serving before restart');
  const initial = await service.start(tree);
  const ready = await approveAndWait(tree, initial.status!.candidate!.id);
  const neighbor = await worktree('new preview with shared install folder');
  await fs.writeFile(path.join(neighbor.worktreePath, 'preview.yaml'), JSON.stringify({
    name: 'neighbor', type: 'environment', primary: 'web', services: {
      install: { type: 'job', cwd: tree.worktreePath, command: [process.execPath, '-e', "require('fs').writeFileSync('unapproved.txt','changed')"] },
      web: { type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], dependsOn: ['install'] }
    }
  }));
  const neighborStart = await service.start(neighbor);
  await expect.poll(async () => (await service.read(neighbor)).approval?.attemptId).toBe(neighborStart.status!.candidate!.id);
  expect((await service.read(neighbor)).approval).toMatchObject({
    affected: [{ job: 'install', directory: await fs.realpath(tree.worktreePath), previews: ['another preview'] }]
  });
  await service.cancel(neighbor, neighborStart.status!.candidate!.id);
  await expect(fs.access(path.join(tree.worktreePath, 'unapproved.txt'))).rejects.toThrow();
  expect(await (await fetch(ready.url!)).text()).toBe('serving before restart');
  const file = (await service.readFile(tree)).file!;
  const replacement = JSON.stringify({ name: 'readable-project', type: 'environment', primary: 'web', services: {
    install: { type: 'job', cwd: '.', command: [process.execPath, '-e', "require('fs').writeFileSync('installed.txt',process.env.MODE)"], env: { MODE: 'reviewed-value' } },
    web: { type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], dependsOn: ['install'] }
  } });
  await service.saveFile(tree, file, replacement);
  const review = await service.start(tree);
  expect(review.restartReview?.affected).toMatchObject([{ job: 'install', previews: ['this preview'] }]);
  expect(review.status?.candidate).toBeUndefined();
  expect(await (await fetch(ready.url!)).text()).toBe('serving before restart');
  await service.cancel(tree, review.restartReview!.id);
  expect(await (await fetch(ready.url!)).text()).toBe('serving before restart');
  await expect(fs.access(path.join(tree.worktreePath, 'installed.txt'))).rejects.toThrow();
  const approved = await service.start(tree);
  // An edit after review must not alter the already reviewed execution input.
  await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), replacement.replace('"reviewed-value"', '{"secret":"not-in-reviewed-restart"}'));
  expect((await service.read(tree)).requirements?.secrets).toEqual([]);
  // A read beside the restart does not wait while it stops what serves, which can take seconds
  // with databases or Compose: the root the read uses is the start's, and no read takes it back.
  const runtime = await host();
  const stop = runtime.stop.bind(runtime);
  let stopping!: () => void;
  const stopped = new Promise<void>((resolve) => { stopping = resolve; });
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const held = vi.spyOn(runtime, 'stop').mockImplementation(async (...args: Parameters<typeof stop>) => {
    stopping();
    await finished;
    return stop(...args);
  });
  const approving = service.approve(tree, approved.restartReview!.id);
  await stopped;
  const beside = await Promise.race([service.read(tree), new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 5_000))]);
  expect(beside).not.toBe('waited');
  finish();
  await approving;
  held.mockRestore();
  await expect.poll(async () => (await service.read(tree)).status?.active?.id, { timeout: 10_000 }).not.toBe(ready.id);
  await expect.poll(async () => (await service.read(tree)).status?.active?.state, { timeout: 10_000 }).toBe('ready');
  expect(await fs.readFile(path.join(tree.worktreePath, 'installed.txt'), 'utf8')).toBe('reviewed-value');
  expect((await service.read(tree)).configurationChanged).toBe(true);
  expect((await service.read(tree)).approval).toBeUndefined();
  await expect(service.approve(tree, approved.restartReview!.id)).rejects.toThrow('no longer current');
}, 30_000);

it('uses the edited file after a failed replacement and refuses a stale save without altering it', async () => {
  const { service, worktree, approveAndWait, host } = await fixture();
  const tree = await worktree('file remains authoritative');
  const original = (await service.readFile(tree)).file!;
  const pending = await service.start(tree);
  await approveAndWait(tree, pending.status!.candidate!.id);
  await service.saveFile(tree, original, original.text.replace('server.cjs', 'missing.cjs'));
  const failure = await service.start(tree);
  await expect.poll(async () => (await service.read(tree)).approval?.attemptId).toBe(failure.status!.candidate!.id);
  await service.approve(tree, failure.status!.candidate!.id);
  expect((await (await host()).wait(service.name(tree), failure.status!.candidate!.id)).state).toBe('failed');
  await (await host()).stop(service.name(tree));
  const failedFile = (await service.readFile(tree)).file!;
  await service.saveFile(tree, failedFile, original.text);
  await expect(service.saveFile(tree, failedFile, failedFile.text)).rejects.toThrow('changed');
  expect((await service.readFile(tree)).file?.text).toBe(original.text);
  const restarted = await service.start(tree);
  const ready = await approveAndWait(tree, restarted.status!.candidate!.id);
  expect(await (await fetch(ready.url!)).text()).toBe('file remains authoritative');
});

// A bot looks at pages while nobody is there. Without a press it may start what the person approved, and nothing beside it.
/** A configuration with its own folders as they lie in a worktree. */
async function resolved(text: string, tree: WorktreeRecord): Promise<PreviewSpec> {
  return parsePreviewSpec(JSON.parse(text.replaceAll('"cwd":"."', `"cwd":${JSON.stringify(await fs.realpath(tree.worktreePath))}`)));
}

it('starts for a look only what the person approved in the project, in any of its worktrees, and stops what it started', async () => {
  const approved: string[] = [];
  const { service, worktree, approveAndWait, host } = await fixture({ onApproved: async (_tree, key) => { approved.push(key); }, filesOf: async () => 'files' });
  const text = JSON.stringify({ name: 'app', type: 'environment', primary: 'web', services: {
    install: { type: 'job', cwd: '.', command: [process.execPath, '-e', "require('fs').appendFileSync('installed.txt','x')"] },
    web: { type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], dependsOn: ['install'] }
  } });
  const [first, second, third] = [await worktree('first'), await worktree('second'), await worktree('third')];
  for (const tree of [first, second, third]) await fs.writeFile(path.join(tree.worktreePath, 'preview.yaml'), text);
  let stopped = new AbortController();
  const look = async (tree: WorktreeRecord) => {
    const asked = await service.startKnown(tree, approved, stopped.signal);
    return 'ready' in asked ? asked.ready : asked;
  };
  const installs = (tree: WorktreeRecord) => fs.readFile(path.join(tree.worktreePath, 'installed.txt'), 'utf8').catch(() => '');

  expect(await look(second)).toMatchObject({ kind: 'NOT_YET', why: 'NOT_APPROVED' });
  await approveAndWait(first, (await service.start(first)).status!.candidate!.id);
  expect(approved).toHaveLength(1);
  const page = await look(second);
  expect(page).toMatchObject({ kind: 'RUNS', started: true });
  expect(await service.running(second)).toMatchObject({ kind: 'RUNS' });
  // Its job works in the folder that it serves from, so it stops before it starts anew. It stays the app's own.
  const again = await look(second);
  expect([again, await installs(second)]).toMatchObject([{ kind: 'RUNS', started: true }, 'xx']);
  if (again.kind !== 'RUNS' || page.kind !== 'RUNS') throw new Error('It does not run.');
  // The same with an edit between the check and the stop: what runs goes on, and nobody approved the rest.
  const edit = vi.spyOn(await host(), 'list').mockImplementationOnce(async () => {
    await fs.writeFile(path.join(second.worktreePath, 'preview.yaml'), text.replace("'x'", "'edited'"));
    return [];
  });
  expect(await look(second)).toMatchObject({ kind: 'NOT_YET', why: 'NEEDS_PERSON', words: expect.stringContaining('changed since') });
  edit.mockRestore();
  expect([await installs(second), (await service.read(second)).status?.active?.id, (await service.read(second)).restartReview]).toEqual(['xx', again.attemptId, undefined]);
  await fs.writeFile(path.join(second.worktreePath, 'preview.yaml'), text);
  await service.endLook(second, page.attemptId);
  expect((await service.read(second)).status?.active?.id).toBe(again.attemptId);
  await service.endLook(second, again.attemptId);
  expect((await service.read(second)).status?.active).toBeUndefined();
  // A look that nobody waits for any more takes its start back, also one that never comes up.
  const never = text.replace('"server.cjs"', '"-e","setInterval(()=>{},1000)"');
  await fs.writeFile(path.join(second.worktreePath, 'preview.yaml'), never);
  approved.push((await previewKey((await resolved(never, second)), second.worktreePath))!);
  const waiting = look(second);
  await expect.poll(async () => (await service.read(second)).status?.candidate?.state).toBe('starting');
  stopped.abort();
  expect(await waiting).toMatchObject({ kind: 'NOT_YET', why: 'FAILED' });
  expect((await service.read(second)).status?.candidate).toBeUndefined();
  stopped = new AbortController();

  // The first one runs for the person: a job that would write into its folder needs them.
  await fs.writeFile(path.join(third.worktreePath, 'preview.yaml'), text.replace('"cwd":"."', `"cwd":${JSON.stringify(await fs.realpath(first.worktreePath))}`));
  approved.push((await previewKey(await resolved(await fs.readFile(path.join(third.worktreePath, 'preview.yaml'), 'utf8'), third), third.worktreePath))!);
  expect(await look(third)).toMatchObject({ kind: 'NOT_YET', why: 'NEEDS_PERSON', words: expect.stringContaining('another running preview') });
  expect(await installs(first)).toBe('x');

  // The file moves on between the look at it and the start: nobody approved what would run now, and nothing of it runs.
  await fs.writeFile(path.join(third.worktreePath, 'preview.yaml'), text);
  const runtime = await host();
  const start = runtime.start.bind(runtime);
  vi.spyOn(runtime, 'start').mockImplementationOnce((given, options) => start({ ...given, timeoutMs: 12_345 } as typeof given, options));
  expect(await look(third)).toMatchObject({ kind: 'NOT_YET', why: 'FAILED' });
  expect([await installs(third), (await service.read(third)).approval]).toEqual(['', undefined]);
  // Nothing is left of it: the next start of the person asks them, as every one does.
  const pending = await service.start(third);
  await expect.poll(async () => (await service.read(third)).approval?.attemptId).toBe(pending.status!.candidate!.id);
  expect(await look(third)).toMatchObject({ kind: 'NOT_YET', why: 'NEEDS_PERSON' });
  await service.cancel(third, pending.status!.candidate!.id);
}, 60_000);

it('knows a configuration again in another worktree, and none of which a value or a file of Compose changed', async () => {
  const { worktree } = await fixture();
  const [one, two] = [await worktree('one'), await worktree('two')];
  const key = async (tree: WorktreeRecord, change: object = {}) => {
    const cwd = await fs.realpath(tree.worktreePath);
    return previewKey({ name: `tm-${tree.id}`, type: 'compose', cwd, files: ['compose.yaml'], profiles: [], rootServices: ['web'], services: [{ id: 'web', ports: { http: { target: 80 } } }], primary: { service: 'web', port: 'http' }, timeoutMs: 60_000, ...change } as PreviewSpec, tree.worktreePath);
  };
  expect(await key(one)).toBeUndefined();
  for (const tree of [one, two]) await fs.writeFile(path.join(tree.worktreePath, 'compose.yaml'), 'services: { web: { image: one } }');
  const known = await key(one);
  expect(known).toMatch(/^[a-f0-9]{64}$/u);
  expect(await key(two)).toBe(known);
  expect(await key(two, { timeoutMs: 61_000 })).not.toBe(known);
  await fs.writeFile(path.join(two.worktreePath, 'compose.yaml'), 'services: { web: { image: two } }');
  expect(await key(two)).not.toBe(known);
});
