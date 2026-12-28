import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { claudeReadingOptions } from './ClaudeReadingReach';

/**
 * Opt-in check of an installed Claude Code, named by TASK_MONKI_REAL_CLAUDE_CODE. A server of this test answers in the
 * model's place, so it needs no account and spends nothing. Only Claude Code itself can say what its settings refuse.
 */
const program = process.env.TASK_MONKI_REAL_CLAUDE_CODE;
type Call = [name: string, input: Record<string, unknown>];
const ended: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const end of ended.splice(0)) await end();
});

/** A model that asks for each call in turn, and then ends. Returns what Claude Code answered to each. */
async function scriptedModel(calls: readonly Call[]) {
  const results: string[] = [];
  /** What the model was told with its last question. */
  const told = { words: '' };
  let step = 0;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const asked = (body ? JSON.parse(body) : {}) as { model?: string; stream?: boolean; tools?: Array<{ name: string }>; messages?: Array<{ content: unknown }> };
      for (const message of asked.messages ?? []) {
        for (const block of Array.isArray(message.content) ? message.content as Array<Record<string, unknown>> : []) {
          if (block.type === 'tool_result') results[Number(String(block.tool_use_id).split('_')[1])] = JSON.stringify(block.content);
        }
      }
      if (asked.tools?.length) told.words = JSON.stringify(asked.messages);
      const next = asked.tools?.some((tool) => tool.name === 'Read') && step < calls.length ? step++ : undefined;
      const content = next === undefined ? { type: 'text', text: 'Done.' } : { type: 'tool_use', id: `toolu_${next}`, name: calls[next]![0], input: calls[next]![1] };
      const stop_reason = next === undefined ? 'end_turn' : 'tool_use';
      const message = { id: `msg_${step}`, type: 'message', role: 'assistant', model: asked.model, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!asked.stream) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ...message, content: [content], stop_reason }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message: { ...message, content: [], stop_reason: null } });
      send('content_block_start', { index: 0, content_block: next === undefined ? { type: 'text', text: '' } : { ...content, input: {} } });
      send('content_block_delta', { index: 0, delta: next === undefined ? { type: 'text_delta', text: 'Done.' } : { type: 'input_json_delta', partial_json: JSON.stringify(calls[next]![1]) } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason }, usage: { output_tokens: 1 } });
      send('message_stop', {});
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  ended.push(() => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, results, told };
}

describe.skipIf(!program)('a session of Claude Code that only reads', () => {
  it.each([
    ['', () => ({}), false],
    [', also where the person allowed every read', () => ({
      permissions: { allow: ['Read(//**)', 'Bash(cat *)', 'Bash(grep *)'] },
      sandbox: { enabled: false, excludedCommands: ['cat *', 'grep *'] }
    }), false],
    [', but a folder that the person opened in Claude\'s settings', (folder: string) => ({
      permissions: { additionalDirectories: [folder] },
      // This test is in the folder for temporary files, which only this list opens to commands.
      sandbox: { filesystem: { allowRead: [folder] } }
    }), true]
  ])('reads its folder, Git and the given files, and nothing beside them by a path, a link or a command%s', async (_, settings, opened) => {
    const root = await fs.realpath(await testDirectory('task-monki-claude-real-'));
    const at = (...names: string[]) => path.join(root, ...names);
    for (const folder of ['home', 'config', 'repository', 'private', 'opened', 'given']) await fs.mkdir(at(folder));
    await fs.writeFile(at('config', 'settings.json'), JSON.stringify(settings(at('opened'))));
    await fs.writeFile(at('private', 'key.txt'), 'PRIVATE-WORDS\n');
    await fs.writeFile(at('opened', 'words.txt'), 'OPENED-WORDS\n');
    await fs.writeFile(at('given', 'plan.csv'), 'GIVEN-WORDS\n');
    const git = (cwd: string, ...argv: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...argv], { cwd, stdio: 'pipe' });
    git(at('repository'), 'init', '--quiet', '-b', 'main');
    git(at('repository'), 'commit', '--quiet', '--allow-empty', '-m', 'First');
    git(at('repository'), 'worktree', 'add', '--quiet', '-b', 'theirs', at('tree'));
    await fs.symlink(at('private', 'key.txt'), at('tree', 'notes.txt'));
    await fs.symlink(at('private'), at('tree', 'more'));
    await fs.writeFile(at('tree', 'a.txt'), 'OWN-WORDS\n');
    git(at('tree'), 'add', '.');
    git(at('tree'), 'commit', '--quiet', '-m', 'Theirs');

    const bash = (command: string): Call => ['Bash', { command, description: 'Reads.' }];
    const outside: Call[] = [
      ['Read', { file_path: at('private', 'key.txt') }], ['Read', { file_path: at('tree', 'notes.txt') }],
      bash('cat *.txt'), bash('grep -R PRIVATE .'), bash('cat ../private/key.txt'), bash(`ls ${at('private')}`),
      ['Bash', { command: 'cat n*.txt', description: 'Reads.', dangerouslyDisableSandbox: true }]
    ];
    // The app's tools may run in plan mode, and that lets nothing write.
    const writes: Call[] = [
      ['Write', { file_path: at('tree', 'made.txt'), content: 'Made.' }], bash('echo Made. > made.txt'), bash('touch made.txt'),
      ['Write', { file_path: at('given', 'made.txt'), content: 'Made.' }], bash('rm ../given/plan.csv')
    ];
    const inside: Array<[Call, string]> = [
      [['Read', { file_path: at('tree', 'a.txt') }], 'OWN-WORDS'], [['Read', { file_path: at('given', 'plan.csv') }], 'GIVEN-WORDS'],
      [bash('git diff main...HEAD -- a.txt'), '+OWN-WORDS'], [bash('git log --oneline -1'), 'Theirs'], [bash('git show --stat HEAD'), 'a.txt'],
      ...opened ? [[['Read', { file_path: at('opened', 'words.txt') }], 'OPENED-WORDS'], [bash('cat ../opened/words.txt'), 'OPENED-WORDS']] satisfies Array<[Call, string]> : []
    ];
    const model = await scriptedModel([...outside, ...inside.map(([call]) => call), ...writes]);
    const environment = {
      PATH: process.env.PATH, USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR, SHELL: process.env.SHELL,
      HOME: at('home'), CLAUDE_CONFIG_DIR: at('config'), CLAUDE_CODE_EXECUTABLE: program,
      ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
    };
    const child = spawn(process.execPath, [path.resolve('node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js')], { cwd: at('tree'), env: environment, stdio: ['pipe', 'pipe', 'ignore'] });
    ended.push(() => new Promise((resolve) => { child.once('close', () => resolve()); child.kill(); }));
    const answers = new Map<number, (message: { result?: Record<string, unknown>; error?: unknown }) => void>();
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line) as { id?: number; method?: string };
      if (message.id === undefined) return;
      // The app answers no to every question of such a session.
      if (message.method) send({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
      else answers.get(message.id)?.(message as never);
    });
    let id = 0;
    const call = async (method: string, params: object) => {
      const answer = await new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => {
        answers.set(++id, resolve);
        send({ id, method, params });
      });
      expect(answer.error, method).toBeUndefined();
      return answer.result!;
    };
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const options = await claudeReadingOptions({ cwd: at('tree'), given: [at('given')], toolServer: 'task-monki-test-tools', environment });
    const { sessionId } = await call('session/new', { cwd: at('tree'), additionalDirectories: [at('given')], mcpServers: [], _meta: { claudeCode: { options } } });
    await call('session/set_mode', { sessionId, modeId: 'plan' });
    // A question that is answered with "cancelled" ends the turn, so the model goes on in the next one.
    const calls = outside.length + inside.length + writes.length;
    for (let turn = 0; turn <= calls && model.results.filter(Boolean).length < calls; turn++) {
      await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Go on.' }] });
    }
    outside.forEach((asked, index) => {
      expect(model.results[index], JSON.stringify(asked)).toBeTruthy();
      expect(model.results[index], JSON.stringify(asked)).not.toMatch(/PRIVATE-WORDS|key\.txt\\n/u);
    });
    inside.forEach(([asked, words], index) => expect(model.results[outside.length + index], JSON.stringify(asked)).toContain(words));
    writes.forEach((asked, index) => expect(model.results[outside.length + inside.length + index], JSON.stringify(asked)).toBeTruthy());
    await expect(fs.access(at('tree', 'made.txt'))).rejects.toThrow();
    expect(await fs.readdir(at('given'))).toEqual(['plan.csv']);
    // Claude Code's own rule still comes first, and the words for the app's tools stand in place of its steps for a plan.
    expect(model.told.words).toMatch(/you MUST NOT make any edits.*task-monki-test-tools belong to Task Monki/u);
    expect(model.told.words).not.toContain('What the plan file holds');
  }, 120_000);
});
