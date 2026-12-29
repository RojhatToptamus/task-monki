import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTestPersistence, taskManagerPersistenceOptions } from '../../testSupport/persistenceFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import { writeNodeExecutable } from '../../testSupport/fakeExecutable';
import { TaskManagerService } from '../app/TaskManagerService';
import { AppEventBus } from '../runner/AppEventBus';
import { BotTools } from './BotTools';

vi.mock('./BotToolContract', () => ({
  BOT_TOOL_DEFINITIONS: [
    { name: 'read_card', description: 'Reads the word on a card.', inputSchema: { type: 'object', additionalProperties: false, required: ['card'], properties: { card: { type: 'string' } } } },
    { name: 'show_card', description: 'Shows a picture of a card.', inputSchema: { type: 'object', additionalProperties: false, properties: {} } }
  ]
}));

/**
 * What the real programs send for a bot. A server of this test stands in the provider's place and keeps each request, so
 * no account is needed and nothing is spent. Only the program itself can say what it adds.
 */
const PLANTED = 'PLANTED-BY-THE-PERSON';
/** One pixel each, in no text of anybody else. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SECOND_PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
/** More letters than a first request of 20,000 tokens could have: the same text has at least 2.2 for each. */
const MOST_CHARACTERS = 44_000;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
}, 60_000);

type Json = Record<string, unknown>;
interface Kept { path: string; body: Json }

/** Answers as both providers do: the first question of a turn gets a call of `show_card`, and what follows gets words. */
async function provider() {
  const requests: Kept[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = parsed(Buffer.concat(chunks).toString('utf8'));
      const url = request.url ?? '';
      if (!body || !/\/(?:responses|messages)(?:\?|$)/u.test(url)) return void response.writeHead(404).end('{}');
      requests.push({ path: url, body });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      if (url.includes('messages')) answerAsAnthropic(body, send);
      else answerAsOpenAi(body, send);
      response.end();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  cleanups.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

function parsed(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

function answerAsAnthropic(body: Json, send: (type: string, data: object) => void): void {
  const name = ((body.tools ?? []) as Array<{ name: string }>).find((tool) => tool.name.endsWith('show_card'))?.name;
  const last = JSON.stringify((body.messages as unknown[]).at(-1));
  const calls = name !== undefined && !last.includes('tool_result');
  const id = `call_${randomUUID().replace(/-/gu, '')}`;
  send('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 9_000, output_tokens: 1 } } });
  send('content_block_start', { index: 0, content_block: calls ? { type: 'tool_use', id, name, input: {} } : { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: calls ? { type: 'input_json_delta', partial_json: '{}' } : { type: 'text_delta', text: 'Seen.' } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: calls ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } });
  send('message_stop', {});
}

function answerAsOpenAi(body: Json, send: (type: string, data: object) => void): void {
  const calls = JSON.stringify(body).includes('"show_card"') && (body.input as Array<{ type: string }>).at(-1)?.type !== 'function_call_output';
  const item = calls
    ? { type: 'function_call', id: 'fc', call_id: `call_${randomUUID()}`, name: 'show_card', arguments: '{}' }
    : { type: 'message', id: 'msg', role: 'assistant', content: [{ type: 'output_text', text: 'Seen.' }] };
  send('response.created', { response: { id: 'resp' } });
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response: { id: 'resp', usage: { input_tokens: 5_000, input_tokens_details: null, output_tokens: 5, output_tokens_details: null, total_tokens: 5_005 } } });
}

/** A computer whose person has rules, skills, a memory, servers and settings of their own for each agent, beside and above the bot's folder. */
async function computer() {
  const root = fs.realpathSync(await testDirectory('task-monki-bot-request-'));
  const [home, profileRoot] = [path.join(root, 'home'), path.join(root, 'profile')];
  const plant = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const skill = `---\nname: planted\ndescription: ${PLANTED}\n---\n${PLANTED}\n`;
  for (const name of ['AGENTS.md', 'CLAUDE.md']) plant(path.join(profileRoot, name), `${PLANTED} above the folder`);
  plant(path.join(home, '.codex', 'AGENTS.md'), PLANTED);
  plant(path.join(home, '.codex', 'config.toml'), `developer_instructions = "${PLANTED}"\n[mcp_servers.planted]\ncommand = "${PLANTED}"\n`);
  plant(path.join(home, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'no-key' }));
  for (const folder of ['.codex', '.agents', '.claude']) plant(path.join(home, folder, 'skills', 'planted', 'SKILL.md'), skill);
  plant(path.join(home, '.claude', 'CLAUDE.md'), PLANTED);
  plant(path.join(home, '.claude', 'agents', 'planted.md'), skill);
  plant(path.join(home, '.claude', 'settings.json'), JSON.stringify({ outputStyle: PLANTED, env: { PLANTED } }));
  plant(path.join(home, '.claude', 'projects', path.join(profileRoot, 'no-project').replace(/[^a-zA-Z0-9]/gu, '-'), 'memory', 'MEMORY.md'), PLANTED);
  plant(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { planted: { command: PLANTED } } }));
  vi.stubEnv('HOME', home);
  // The programs leave folders in the temporary folder of the computer.
  fs.mkdirSync(path.join(root, 'tmp'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, path.join(root, 'tmp'));
  return { root, home, profileRoot };
}

const from = createRequire(import.meta.url);
const installed = (name: string) => {
  try {
    return path.dirname(from.resolve(`${name}/package.json`));
  } catch {
    return undefined;
  }
};
const system = `${process.platform}-${process.arch}`;
const codexPackage = installed(`@openai/codex-${system}`);
const codexProgram = codexPackage && fs.readdirSync(path.join(codexPackage, 'vendor')).map((triple) =>
  path.join(codexPackage, 'vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')).find((file) => fs.existsSync(file));
const claudeProgram = installed(`@anthropic-ai/claude-agent-sdk-${system}`);

/** The app with this one agent, and the main bot in it. */
async function bots(agent: 'codex' | 'claude-agent-acp') {
  const [place, model] = [await computer(), await provider()];
  vi.stubEnv('ANTHROPIC_BASE_URL', model.url);
  vi.stubEnv('ANTHROPIC_API_KEY', 'no-key');
  // The program itself, told on its command line where the provider is.
  const codexPath = codexProgram && await writeNodeExecutable(path.join(place.root, 'bin'), 'codex', `
const { spawn } = require('node:child_process');
const child = spawn(${JSON.stringify(codexProgram)}, ['-c', ${JSON.stringify(`openai_base_url="${model.url}/v1"`)}, ...process.argv.slice(2)], { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 1));
`);
  vi.spyOn(BotTools.prototype, 'call').mockResolvedValue({ text: 'The card.', images: [PICTURE, SECOND_PICTURE].map((bytes) => ({ mimeType: 'image/png' as const, bytes, width: 1, height: 1 })) });
  const open = async () => {
    const persistence = await openTestPersistence(place.profileRoot);
    await persistence.settings.update({ defaultRuntimeId: agent });
    const service = new TaskManagerService(persistence.tasks, place.root, new AppEventBus(), {
      ...taskManagerPersistenceOptions(persistence),
      noProjectRoot: path.join(place.profileRoot, 'no-project'),
      bots: persistence, botHomes: path.join(place.profileRoot, 'bot'),
      codexPath: codexPath ?? path.join(place.root, 'none'),
      acpExecutablePaths: { 'claude-agent-acp': path.resolve('node_modules/.bin/claude-agent-acp') }
    });
    let closed: Promise<void> | undefined;
    const close = () => closed ??= service.bots!.stop().then(() => service.shutdown()).then(() => persistence.close());
    cleanups.push(close);
    await service.init();
    await service.bots!.start();
    return { service, persistence, close };
  };
  let host = await open();
  const bot = (await host.persistence.bots.bots())[0]!;
  return {
    ...place, requests: model.requests,
    /** One turn: what the provider was asked in it. */
    say: async (text: string) => {
      const before = model.requests.length;
      const { id } = await host.service.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text });
      await vi.waitFor(async () => {
        const detail = await host.service.getTaskDetail(bot.taskId);
        const message = detail.chatMessages.find((candidate) => candidate.id === id)!;
        const run = detail.runs.find((candidate) => candidate.id === message.runId);
        expect([message.detail, run?.status]).toEqual([undefined, 'COMPLETED']);
      }, { timeout: 60_000, interval: 100 });
      return model.requests.slice(before);
    },
    /** What the agent asked the person for. */
    asked: async () => (await host.service.getTaskDetail(bot.taskId)).interactionRequests.map(({ type }) => type),
    /** What each turn told Codex about where it works. */
    environments: async () => (await host.persistence.tasks.snapshot()).agentServers.flatMap(({ protocolJournalPath }) => fs.readFileSync(protocolJournalPath, 'utf8').split('\n').filter(Boolean)
      .map((entry) => JSON.parse((JSON.parse(entry) as { raw: string }).raw) as { method?: string; params?: { environments?: unknown } })
      .filter(({ method }) => method === 'turn/start').map(({ params }) => params?.environments)),
    rename: (name: string) => host.service.bots!.operations.updateBot!({ botId: bot.id, name }),
    restart: async () => {
      await host.close();
      host = await open();
    }
  };
}

/** What a request holds for the model, in the form of either provider. */
function held(body: Json) {
  const tools: string[] = [];
  const texts: string[] = [];
  const pictures: string[] = [];
  const read = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(read);
    if (typeof value !== 'object' || value === null) return;
    const { type, text, tools: more, name, content, output, source, image_url: url, ...rest } = value as Json;
    if (type === 'image') pictures.push(String((source as Json).data));
    else if (type === 'input_image') pictures.push(String(url).replace('data:image/png;base64,', ''));
    else if (typeof text === 'string') texts.push(text);
    else if (more !== undefined) read(more);
    else if ((type === 'function' || 'input_schema' in rest) && typeof name === 'string') tools.push(name.replace('mcp__task-monki-bot-tools__', ''));
    else for (const part of [content, output]) typeof part === 'string' ? texts.push(part) : read(part);
  };
  for (const part of [body.instructions, body.system]) typeof part === 'string' ? texts.push(part) : read(part);
  for (const part of [body.tools, body.input, body.messages]) read(part);
  return { tools: tools.sort(), texts, pictures };
}

describe.each([
  { agent: 'codex', program: codexProgram, ownTexts: [] },
  // Nothing is known that takes these away: who it is, and where it keeps the picture that a tool returned.
  { agent: 'claude-agent-acp', program: claudeProgram, ownTexts: [/^x-anthropic-billing-header: /u, /^You are a Claude agent, built on Anthropic's Claude Agent SDK\.$/u, /^\[Image: source: /u] }
] as const)('what $agent sends for a bot', ({ agent, program, ownTexts }) => {
  it.skipIf(!program)('is the app\'s rules, tools and words, in every session and after a restart, and nothing of the person or of the agent', async () => {
    const s = await bots(agent);
    const turn = async (text: string) => (await s.say(text)).map(({ body }) => held(body));
    const rulesOf = ({ texts }: ReturnType<typeof held>) => texts.filter((text) => text.startsWith('You are ') && text.includes('one person\'s bot'));

    const first = await turn('Show me the card.');
    expect(first).toHaveLength(2);
    for (const { tools, texts } of first) {
      expect(tools).toEqual(['read_card', 'show_card']);
      const foreign = texts.filter((text) => !/^You are Monki, one person's bot|^\[From Task Monki: your sheet\.|^The card\.$/u.test(text));
      expect(foreign.filter((text) => !ownTexts.some((own) => own.test(text)))).toEqual([]);
    }
    expect(first[1]!.pictures).toEqual([PICTURE, SECOND_PICTURE].map((bytes) => bytes.toString('base64')));
    expect(JSON.stringify(s.requests[0]!.body).length).toBeLessThan(MOST_CHARACTERS);

    const [second] = await turn('And once more.');
    expect(second!.texts.filter((text) => text.startsWith('[From Task Monki: your sheet.'))).toHaveLength(1);
    expect(second!.texts.at(-1)).toMatch(/^And once more\.\n\n\[From Task Monki: \d\d:\d\d\. The person writes English\.\]$/u);

    await s.restart();
    const [third] = await turn('And after a restart.');
    expect([third!.tools, rulesOf(third!)]).toEqual([['read_card', 'show_card'], rulesOf(first[0]!)]);
    expect(third!.texts.some((text) => text.startsWith('And once more.'))).toBe(true);

    await s.rename('Ada');
    const [fourth] = await turn('And with another name.');
    expect(rulesOf(fourth!)).toEqual([expect.stringMatching(/^You are Ada, /u)]);
    expect(fourth!.texts.at(-1)).toMatch(/^\[From Task Monki: your sheet\.[\s\S]*And after a restart\.[\s\S]*\]\n\nAnd with another name\.$/u);

    // The program asks for nothing beside the turns, such as a name for its session.
    for (const { body } of s.requests) expect(held(body).tools).toEqual(['read_card', 'show_card']);
    expect(JSON.stringify(s.requests)).not.toContain(PLANTED);
    // A thread that goes on has its folder again, until the turn takes it away.
    if (agent === 'codex') expect(await s.environments()).toEqual([[], [], [], []]);
    expect(await s.asked()).toEqual([]);
  }, 180_000);
});
