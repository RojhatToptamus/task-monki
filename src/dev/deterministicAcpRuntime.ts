import path from 'node:path';
import type { AcpRuntimeProfile } from '../core/agent/acp/AcpRuntimeProfiles';

/**
 * A deterministic ACP agent for tests and local checks: a Node.js script that answers prompts by a fixed
 * script, writes only inside its owned root and its own home, and cannot load network modules, so no provider
 * is ever contacted. As a provider does, it keeps its sessions in its home, so a session resumes in a later
 * process until that home is emptied. It is a test substitute, never a product runtime; only test harnesses
 * register it.
 */
export const DETERMINISTIC_ACP_RUNTIME_ID = 'deterministic-acp';
const RUNTIME_ID = DETERMINISTIC_ACP_RUNTIME_ID;

/**
 * Its stand-in for Claude's subscription sign-in: the code it takes, once, and the
 * address it prints. Any other code with a `#` fails the sign-in, as a code the provider
 * refuses does; one without is said as not a whole code, and it waits for another.
 */
export const DETERMINISTIC_SIGN_IN_CODE = 'deterministic-code#deterministic-state';
export const DETERMINISTIC_SIGN_IN_ADDRESS = 'https://claude.example.test/oauth/authorize?code=true&state=deterministic-state';
/** The account its stand-in signs in as. */
export const DETERMINISTIC_SIGN_IN_EMAIL = 'person@example.test';
/**
 * The only `ANTHROPIC_API_KEY` it accepts: a test key with this prefix, so a key connection's
 * process can be checked. Any other value in its environment stops it.
 */
export const DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX = 'task-monki-test-key-';
/**
 * The access tokens its stand-in sign-in stores, as Claude Code stores a plan's in
 * `.credentials.json`: a test token with this prefix.
 */
const DETERMINISTIC_TEST_OAUTH_TOKEN_PREFIX = 'task-monki-test-oauth-';

export function deterministicAcpProfile(providerScriptPath: string): AcpRuntimeProfile {
  return {
    descriptor: {
      id: RUNTIME_ID,
      displayName: 'Deterministic ACP test runtime',
      kind: 'ACP_AGENT',
      transport: 'STDIO',
      lifecycleScope: 'APPLICATION',
      startupPolicy: 'ON_DEMAND',
      ways: [{ kind: 'system', way: 'OWN_LOGIN' }]
    },
    executableEnvironmentKey: 'TASK_MONKI_DETERMINISTIC_ACP_BIN',
    executableCandidates: [process.execPath],
    argv: [providerScriptPath],
    versionArgv: ['--version'],
    launchContractProbe: {
      argv: ['--version'],
      description: 'Node runtime used by the deterministic ACP test child',
      requiredOutput: [{ pattern: /^v\d+/u, description: 'Node version' }]
    },
    defaultModelProvider: 'task-monki-test',
    defaultModel: 'deterministic',
    environmentPolicy: {
      contractId: 'task-monki/deterministic-acp-environment@v1',
      allowedKeys: [],
      sensitiveKeys: []
    },
    // on-request lets a test run a genuine approval round trip ([agent-test:approval]).
    approvalPolicies: ['never', 'on-request'],
    // Reviews, refinements and questions run in its read-only mode, where it only answers them and writes nothing.
    readOnlyTurnPolicy: {
      kind: 'SESSION_MODE',
      modeId: 'read-only',
      policyId: 'deterministic-acp/read-only@v1',
      detail: 'The deterministic test agent answers only reviews, refinements and questions in its read-only mode and writes nothing. Task Monki also compares repository state after the turn.'
    },
    botSession: { modeId: 'default', proven: true }
  };
}

/**
 * `openCode`: it reports its sessions as OpenCode does. Its modes are a config option alone, and it takes no
 * `session/set_mode`; each model's value and name lead with the provider that serves it, one model by two of them;
 * it reads its model list again as the first model is chosen, which takes one away and brings another; and its
 * question's fields are named as OpenCode names them.
 * `reviews`: it has Claude's `auto` mode, also as a config option. Its quick model lacks it, and accepts edits by itself then.
 * `quota`: it reports how much of its limits is used, as Claude does: this many percent of a window that ends in half an hour.
 */
export function deterministicAcpSource(ownedRoot: string, providerLogPath: string, options: { openCode?: true; reviews?: true; quota?: number; folders?: true } = {}): string {
  return `
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const readline = require('node:readline');
const ownedRoot = ${JSON.stringify(path.resolve(ownedRoot))};
const logPath = ${JSON.stringify(providerLogPath)};
const sessions = new Map();
// Each model offers its own efforts, as Claude's do: the quick one only low.
const OPENCODE = ${JSON.stringify(options.openCode === true)};
const REVIEWS = ${JSON.stringify(options.reviews === true)};
const QUOTA = ${JSON.stringify(options.quota ?? null)};
const windowEnd = new Date(Date.now() + 30 * 60_000).toISOString();
const quota = () => ({ pools: [{ poolId: 'plan', label: 'Plan usage', state: 'available', meters: [
  { meterId: 'five_hour', label: '5-hour limit', usedPercent: QUOTA, window: 'PT5H', resetsAt: windowEnd, status: 'warning' }] }] });
const EFFORTS = OPENCODE
  ? { 'acme/deterministic': [], 'zenith/deterministic': ['low', 'medium', 'high'], 'acme/retired': [], 'acme/new': [] }
  : { deterministic: ['low', 'medium', 'high'], 'deterministic-quick': ['low'] };
const MODELS = OPENCODE
  ? [{ value: 'acme/deterministic', name: 'Acme / Deterministic' }, { value: 'zenith/deterministic', name: 'Zenith / Deterministic' }]
  : [{ value: 'deterministic', name: 'Deterministic' }, { value: 'deterministic-quick', name: 'Deterministic quick' }];
let listRead = !OPENCODE;
const modelsNow = () => (!OPENCODE ? MODELS : [...MODELS, listRead ? { value: 'acme/new', name: 'Acme / New' } : { value: 'acme/retired', name: 'Acme / Retired' }]);
const MODES = OPENCODE
  ? [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }, { id: 'task-monki-read-only', name: 'Read-only' }]
  : [{ id: 'default', name: 'Default' }, { id: 'read-only', name: 'Read-only' }, { id: 'plan', name: 'Plan' },
    ...(REVIEWS ? [{ id: 'accept-edits', name: 'Accept edits' }, { id: 'auto', name: 'Auto' }] : [])];
// OpenCode's Preview conversation runs in its plan mode, where it can ask.
const READ_ONLY_MODES = OPENCODE ? ['task-monki-read-only'] : ['read-only', 'plan'];
function configOptions(session) {
  const effort = {
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: session.effort,
    options: EFFORTS[session.model].map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) }))
  };
  return [{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: session.model,
    options: modelsNow()
  },
  ...(effort.options.length > 0 ? [effort] : []),
  ...(OPENCODE || REVIEWS ? [{
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: session.mode,
    options: MODES.map((mode) => ({ value: mode.id, name: mode.name }))
  }] : [])];
}
const sessionState = (session) => ({
  ...(OPENCODE ? {} : { modes: { currentModeId: session.mode, availableModes: MODES } }),
  configOptions: configOptions(session)
});
// What session/resume needs, in its home as a provider keeps it: a session outlives its process.
const sessionStore = process.env.HOME ? path.join(process.env.HOME, 'deterministic-acp-sessions') : undefined;
const SESSION_ID = /^deterministic-session-[0-9a-f-]+$/u;
const saveSession = (sessionId) => {
  if (!sessionStore) return;
  try {
    fs.mkdirSync(sessionStore, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(sessionStore, sessionId + '.json'), JSON.stringify(sessions.get(sessionId)), { mode: 0o600 });
  } catch (error) {
    // A home it cannot write keeps the session in this process alone.
    log('session-store-failed', { message: String(error && error.message) });
  }
};
const findSession = (sessionId) => {
  if (sessions.has(sessionId)) return sessions.get(sessionId);
  if (!sessionStore || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined;
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(sessionStore, sessionId + '.json'), 'utf8'));
    sessions.set(sessionId, stored);
    return stored;
  } catch {
    return undefined;
  }
};
const ownTurns = new Map();
// The programs with the app's own tools, as the app names them at each start of a session.
const toolServers = new Map();
const pendingPrompts = new Map();
const pendingPermissions = new Map();
const pendingQuestions = new Map();
let permissionCounter = 0;
const streamingPrompts = new Map();

const log = (event, detail = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...detail });
  fs.appendFileSync(logPath, line + '\\n');
};
const originalModuleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (/^(?:node:)?(?:net|http|https|http2|tls|dgram|dns)(?:\\/|$)|^undici(?:\\/|$)/u.test(request)) {
    log('network-access-rejected', { request });
    throw new Error('The deterministic ACP runtime cannot load network modules.');
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  value: () => {
    throw new Error('The deterministic ACP runtime cannot use fetch.');
  }
});
for (const key of ['WebSocket', 'EventSource']) {
  if (key in globalThis) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: class {
        constructor() {
          throw new Error('The deterministic ACP runtime cannot create network clients.');
        }
      }
    });
  }
}
log('network-guard-installed');
const TEST_KEY_PREFIX = ${JSON.stringify(DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX)};
const acceptedTestKey = (value) => typeof value === 'string' && value.startsWith(TEST_KEY_PREFIX);
// Claude Code's sign-in, account and sign-out, as \`claude-agent-acp --cli\` runs them:
// the sign-in prints an address and a paste prompt and takes one code, writing a stand-in
// credential into its config folder; \`auth status --json\` reports it.
const credentialFile = () => process.env.CLAUDE_CONFIG_DIR
  ? path.join(process.env.CLAUDE_CONFIG_DIR, '.deterministic-credentials.json')
  : undefined;
// The plan's stored sign-in as Claude Code keeps it on Linux: \`claudeAiOauth\` with a test
// token, which \`auth status\` renews within five minutes of its end, as Claude Code does.
const OAUTH_PREFIX = ${JSON.stringify(DETERMINISTIC_TEST_OAUTH_TOKEN_PREFIX)};
const STORED_SIGN_IN_MS = 8 * 60 * 60 * 1000;
const oauthFile = () => process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json') : undefined;
const signedOutAtStart = fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR ?? process.env.HOME ?? '', 'agent-test-signed-out'));
const storeOauth = (file) => {
  const random = () => require('node:crypto').randomBytes(12).toString('hex');
  fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: {
    accessToken: OAUTH_PREFIX + random(),
    refreshToken: 'task-monki-test-refresh-' + random(),
    expiresAt: Date.now() + STORED_SIGN_IN_MS,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
    rateLimitTier: 'default_claude_max_5x'
  } }), { mode: 0o600 });
};
function runDeterministicCli(args) {
  if (process.env.ANTHROPIC_API_KEY && !acceptedTestKey(process.env.ANTHROPIC_API_KEY)) {
    log('credential-environment-rejected', { key: 'ANTHROPIC_API_KEY' });
    process.exit(91);
  }
  log('cli', {
    args,
    browser: process.env.BROWSER ?? null,
    electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE !== undefined,
    claudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? null
  });
  const file = credentialFile();
  if (args[0] === '--help') {
    process.stdout.write('Usage: claude [options] [command] [prompt]\\n');
    process.exit(0);
  }
  if (args[0] === 'auth' && args[1] === 'status') {
    const stored = oauthFile();
    if (stored && fs.existsSync(stored)) {
      const oauth = JSON.parse(fs.readFileSync(stored, 'utf8')).claudeAiOauth;
      if (oauth && oauth.expiresAt - Date.now() <= 5 * 60 * 1000) {
        storeOauth(stored);
        log('cli-renewed');
      }
    }
    const status = { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', configDirectory: process.env.CLAUDE_CONFIG_DIR ?? null };
    if (acceptedTestKey(process.env.ANTHROPIC_API_KEY)) {
      Object.assign(status, { loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' });
    } else if (file && fs.existsSync(file)) {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.assign(status, {
        loggedIn: true,
        authMethod: 'claude.ai',
        email: stored.email,
        orgId: 'deterministic-org',
        subscriptionType: stored.subscriptionType,
        planTier: stored.planTier,
        storedClaudeAiLogin: true
      });
    }
    process.stdout.write(JSON.stringify(status, null, 2) + '\\n');
    process.exit(status.loggedIn ? 0 : 1);
  }
  if (args[0] === 'auth' && args[1] === 'logout') {
    if (file) fs.rmSync(file, { force: true });
    if (oauthFile()) fs.rmSync(oauthFile(), { force: true });
    process.stdout.write('Successfully logged out from your Anthropic account.\\n');
    process.exit(0);
  }
  if (args[0] === 'auth' && args[1] === 'login') {
    if (!file) {
      process.stderr.write("Couldn't log in: no config folder.\\n");
      process.exit(1);
    }
    process.stdout.write('Opening browser to sign in\\u2026\\n');
    // As Claude Code may print it even into a pipe: an OSC 8 hyperlink around the address.
    const address = ${JSON.stringify(DETERMINISTIC_SIGN_IN_ADDRESS)};
    process.stdout.write("If the browser didn't open, visit: \\u001b]8;;" + address + '\\u0007' + address + '\\u001b]8;;\\u0007\\n');
    process.stdout.write('Paste code here if prompted > ');
    const lines = readline.createInterface({ input: process.stdin });
    lines.on('line', (line) => {
      const code = line.trim();
      if (!code.includes('#')) {
        process.stderr.write("That doesn't look like the full code. Copy all of it, including the # in the middle.\\n");
        return;
      }
      if (code !== ${JSON.stringify(DETERMINISTIC_SIGN_IN_CODE)}) {
        process.stderr.write("Couldn't log in: Request failed with status code 400\\n");
        process.exit(1);
      }
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify({ email: ${JSON.stringify(DETERMINISTIC_SIGN_IN_EMAIL)}, subscriptionType: 'max', planTier: 'max_5x' }), { mode: 0o600 });
      storeOauth(oauthFile());
      log('cli-signed-in');
      process.stdout.write('Login successful.\\n');
      process.exit(0);
    });
    lines.on('close', () => {
      process.stderr.write("Couldn't log in: Input ended before a code was pasted.\\n");
      process.exit(1);
    });
    return;
  }
  process.stderr.write('The deterministic CLI has no such command.\\n');
  process.exit(2);
}
const cliAt = process.argv.indexOf('--cli');
if (cliAt >= 0) {
  runDeterministicCli(process.argv.slice(cliAt + 1));
} else if (process.argv.length === 3 && process.argv[2] === '--version') {
  process.stdout.write('0.0.0-deterministic\\n');
  process.exit(0);
} else {
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
const update = (sessionId, value) => send({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId, update: value }
});
const insideOwnedRoot = (candidate) => {
  const resolved = path.resolve(candidate);
  return resolved === ownedRoot || resolved.startsWith(ownedRoot + path.sep);
};
// Calls the app's tools one after the other through the session's own server, as a provider does, and writes down each answer.
// An id that is given goes with the call as Claude Code sends it, so a call can come twice.
async function callTools(sessionId, calls) {
  const [server] = toolServers.get(sessionId);
  const child = require('node:child_process').spawn(server.command, server.args, {
    env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])), stdio: ['pipe', 'pipe', 'ignore']
  });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const answer = JSON.parse(line);
    waiting.get(answer.id)?.(answer.result ?? { content: [{ type: 'text', text: JSON.stringify(answer.error) }] });
  });
  const request = (id, method, params) => new Promise((resolve) => {
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
  try {
    await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'deterministic', version: '1' } });
    await request(2, 'tools/list', {});
    for (const [index, { name, arguments: input, id }] of calls.entries()) {
      const toolCallId = 'deterministic-tool-' + index + '-' + Date.now();
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'mcp__' + server.name + '__' + name, kind: 'other', status: 'in_progress', rawInput: input });
      const result = await request(3 + index, 'tools/call', { name, arguments: input, ...(id ? { _meta: { 'claudecode/toolUseId': id } } : {}) });
      const text = result.content.map((part) => part.text ?? '(a picture)').join('\\n');
      log('tool', { name, input, text });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: result.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }] });
    }
  } finally {
    child.kill();
  }
}
// Runs what is left of a session's commands, one after the other. In its reviewing mode a second model answers first, as the
// command says ('review'), and hands on what it leaves open. All else is asked, and a refusal ends the turn only where the command says so ('ends').
const runCommands = (sessionId, promptId) => {
  const session = sessions.get(sessionId);
  const [next] = session.commands ?? [];
  if (!next) {
    const refused = (session.refused ?? []).join(', ');
    delete session.refused;
    saveSession(sessionId);
    update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'deterministic-commands-' + promptId, content: { type: 'text', text: refused ? 'Done. Left out: ' + refused : 'Done.' } });
    finish(promptId, 'end_turn');
    return;
  }
  const toolCallId = 'deterministic-command-' + (++permissionCounter);
  const toolCall = {
    toolCallId, title: next.command ?? 'Write ' + next.path, kind: next.command ? 'execute' : 'edit', status: 'pending',
    rawInput: next.command ? { command: next.command, ...(next.cwd ? { cwd: path.resolve(session.cwd, next.cwd) } : {}) } : { path: next.path },
    ...(next.path ? { locations: [{ path: path.resolve(session.cwd, next.path) }] } : {})
  };
  update(sessionId, { sessionUpdate: 'tool_call', ...toolCall });
  const ended = (allowed, by) => {
    session.commands.shift();
    if (!allowed) session.refused = [...(session.refused ?? []), next.command ?? next.path];
    saveSession(sessionId);
    log('command', { command: next.command ?? next.path, allowed, by, mode: session.mode });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' });
    if (!allowed && next.ends) {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'deterministic-commands-' + promptId, content: { type: 'text', text: 'I run this command.' } });
      return finish(promptId, 'cancelled');
    }
    runCommands(sessionId, promptId);
  };
  if (session.mode === 'auto' && next.review) return ended(next.review === 'allows', 'reviewer');
  const requestId = 'deterministic-permission-' + toolCallId;
  pendingPermissions.set(requestId, { sessionId, promptId, cwd: session.cwd, ended });
  send({ jsonrpc: '2.0', id: requestId, method: 'session/request_permission', params: {
    sessionId, toolCall, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }]
  } });
};
const promptText = (message) => JSON.stringify(message.params?.prompt ?? []);
const finish = (id, stopReason) => send({
  jsonrpc: '2.0',
  id,
  result: { stopReason }
});
const streamPrompt = (sessionId, promptId, chunkCount, delayMs) => {
  const state = { canceled: false, emitted: 0 };
  streamingPrompts.set(sessionId, state);
  update(sessionId, {
    sessionUpdate: 'plan',
    entries: [
      { content: 'Stream bounded deterministic provider activity', priority: 'high', status: 'in_progress' },
      { content: 'Finish after the requested chunk count', priority: 'medium', status: 'pending' }
    ]
  });
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: 'deterministic-long-output',
    title: 'Generate bounded provider output',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { chunkCount }
  });
  const emitBatch = () => {
    if (state.canceled) {
      streamingPrompts.delete(sessionId);
      finish(promptId, 'cancelled');
      return;
    }
    const end = Math.min(chunkCount, state.emitted + 16);
    while (state.emitted < end) {
      const index = state.emitted;
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-long-message',
        content: {
          type: 'text',
          text: 'chunk-' + String(index).padStart(5, '0') + ':' + 'x'.repeat(512) + '\\n'
        }
      });
      state.emitted += 1;
      if (state.emitted % 250 === 0) {
        update(sessionId, {
          sessionUpdate: 'plan',
          entries: [
            { content: 'Stream bounded deterministic provider activity', priority: 'high', status: 'in_progress' },
            { content: 'Finish after the requested chunk count', priority: 'medium', status: 'pending' }
          ]
        });
        update(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'deterministic-long-output',
          kind: 'execute',
          status: 'in_progress',
          rawOutput: { emitted: state.emitted, chunkCount }
        });
      }
    }
    if (state.emitted < chunkCount) {
      if (delayMs > 0) {
        setTimeout(emitBatch, delayMs);
      } else {
        setImmediate(emitBatch);
      }
      return;
    }
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'deterministic-long-output',
      kind: 'execute',
      status: 'completed',
      rawOutput: { emitted: state.emitted, chunkCount }
    });
    update(sessionId, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Stream bounded deterministic provider activity', priority: 'high', status: 'completed' },
        { content: 'Finish after the requested chunk count', priority: 'medium', status: 'completed' }
      ]
    });
    streamingPrompts.delete(sessionId);
    finish(promptId, 'end_turn');
  };
  setImmediate(emitBatch);
};

// An empty variable is unset, as Claude Code reads it: a gateway launch blanks the key beside its token.
for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY']) {
  if (process.env[key] && !(key === 'ANTHROPIC_API_KEY' && acceptedTestKey(process.env[key]))) {
    log('credential-environment-rejected', { key });
    process.exit(91);
  }
}

log('started', OPENCODE ? { openCodeConfig: process.env.OPENCODE_CONFIG_CONTENT ?? null, readsProject: process.env.OPENCODE_CONFIG_PROJECT_DISABLE !== 'true' } : {});
const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  const message = JSON.parse(line);
  log('received', { method: message.method, ...(message.params?._meta ? { meta: message.params._meta } : {}), ...(message.params?.additionalDirectories ? { folders: message.params.additionalDirectories } : {}), ...(message.params?.configId === 'mode' ? { mode: message.params.value } : {}) });
  if (message.method === undefined && pendingPermissions.has(message.id)) {
    // The person's answer to [agent-test:approval]: write the file only when allowed.
    const pending = pendingPermissions.get(message.id);
    pendingPermissions.delete(message.id);
    const outcome = message.result && message.result.outcome;
    if (outcome && outcome.outcome === 'cancelled') {
      finish(pending.promptId, 'cancelled');
      return;
    }
    const allowed = Boolean(outcome && outcome.outcome === 'selected' && outcome.optionId === 'allow');
    if (pending.ended) {
      pending.ended(allowed, 'answer');
      return;
    }
    if (allowed) fs.writeFileSync(path.join(pending.cwd, 'agent-output.txt'), 'TASK_MONKI_DETERMINISTIC_AGENT_OK\\n');
    update(pending.sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'deterministic-approval',
      kind: 'edit',
      status: allowed ? 'completed' : 'failed'
    });
    update(pending.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'deterministic-approval-message',
      content: { type: 'text', text: allowed ? 'Wrote the file you approved.' : 'Not written: the change was declined.' }
    });
    finish(pending.promptId, 'end_turn');
    return;
  }
  if (message.method === undefined && pendingQuestions.has(message.id)) {
    // The person's answer to [agent-test:question]: the turn ends saying it was taken.
    const pending = pendingQuestions.get(message.id);
    pendingQuestions.delete(message.id);
    const answered = message.result && message.result.action === 'accept';
    update(pending.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'deterministic-question-message',
      content: { type: 'text', text: answered ? 'Rounding as you answered.' : 'No answer: rounding stays as it was.' }
    });
    finish(pending.promptId, 'end_turn');
    return;
  }
  if (message.method === 'initialize') {
    // A client that runs terminal sign-ins gets Claude's subscription sign-in, named as
    // claude-agent-acp names it: this agent again, with the CLI's arguments.
    const terminalAuth = message.params?.clientCapabilities?._meta?.['terminal-auth'] === true;
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: 1,
        authMethods: terminalAuth ? [{
          id: 'claude-ai-login',
          name: 'Claude Subscription',
          description: 'Use Claude subscription',
          type: 'terminal',
          args: ['--cli', 'auth', 'login', '--claudeai'],
          _meta: { 'terminal-auth': {
            command: process.execPath,
            args: [process.argv[1], '--cli', 'auth', 'login', '--claudeai'],
            label: 'Claude Login'
          } }
        }] : [],
        agentCapabilities: {
          ...(QUOTA === null ? {} : { quota: {} }),
          sessionCapabilities: { resume: {}, close: {}, fork: {}${options.folders ? ', additionalDirectories: {}' : ''} }
        },
        _meta: { steering: { supported: true } },
        agentInfo: {
          name: 'task-monki-deterministic-acp',
          title: 'Deterministic ACP test runtime',
          version: '1.0.0'
        }
      }
    });
    return;
  }
  // As Grok answers where its sign-in ended: it opens no session until its process starts signed in.
  if (signedOutAtStart && ['session/new', 'session/fork', 'session/resume', 'session/load'].includes(message.method)) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required: no auth method id provided.' } });
    return;
  }
  if (message.method === 'session/new' || message.method === 'session/fork') {
    const cwd = message.params?.cwd;
    const source = message.method === 'session/fork' ? findSession(message.params?.sessionId) : undefined;
    if (message.method === 'session/fork' && !source) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'unknown deterministic session' } });
      return;
    }
    if (typeof cwd !== 'string' || !insideOwnedRoot(cwd)) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'cwd is outside the owned test root' } });
      return;
    }
    const sessionId = 'deterministic-session-' + require('node:crypto').randomUUID();
    sessions.set(sessionId, { ...(source ?? { mode: MODES[0].id, model: MODELS[0].value, effort: 'medium' }), cwd });
    toolServers.set(sessionId, message.params?.mcpServers ?? []);
    saveSession(sessionId);
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId, ...sessionState(sessions.get(sessionId)) } });
    return;
  }
  if (message.method === 'session/resume' || message.method === 'session/load') {
    const sessionId = message.params?.sessionId;
    if (!findSession(sessionId)) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32002, message: 'Resource not found' } });
      return;
    }
    toolServers.set(sessionId, message.params?.mcpServers ?? []);
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId, ...sessionState(sessions.get(sessionId)) } });
    return;
  }
  if (message.method === 'session/set_mode') {
    const session = sessions.get(message.params?.sessionId);
    if (OPENCODE || !session || !MODES.some((mode) => mode.id === message.params?.modeId)) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'unknown deterministic session or mode' } });
      return;
    }
    session.mode = message.params.modeId;
    saveSession(message.params.sessionId);
    send({ jsonrpc: '2.0', id: message.id, result: {} });
    return;
  }
  if (message.method === 'session/set_config_option') {
    // Two models and three efforts, so a model list and a picker have a choice to make.
    const session = sessions.get(message.params?.sessionId);
    listRead = listRead || message.params?.configId === 'model';
    const option = session && configOptions(session).find((candidate) => candidate.id === message.params?.configId);
    if (!option || !option.options.some((choice) => choice.value === message.params?.value)) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'unknown deterministic session or config value' } });
      return;
    }
    if (option.id === 'model') {
      session.model = message.params.value;
      if (!EFFORTS[session.model].includes(session.effort)) session.effort = EFFORTS[session.model][0] ?? 'medium';
    } else session[option.id] = message.params.value;
    if (session.mode === 'auto' && session.model === 'deterministic-quick') session.mode = 'accept-edits';
    saveSession(message.params.sessionId);
    send({ jsonrpc: '2.0', id: message.id, result: { configOptions: configOptions(session) } });
    return;
  }
  if (message.method === '_session/steering') {
    // A message during a turn: a waiting turn takes it and goes on. With [agent-test:too-late] the
    // turn ends as the message comes, so its agent asks for a turn of its own.
    const sessionId = message.params?.sessionId;
    const promptId = pendingPrompts.get(sessionId);
    const tooLate = promptText(message).includes('[agent-test:too-late]');
    send({ jsonrpc: '2.0', id: message.id, result: { outcome: promptId === undefined || tooLate ? 'promptRequired' : 'injected' } });
    if (promptId !== undefined && tooLate) {
      pendingPrompts.delete(sessionId);
      finish(promptId, 'end_turn');
    }
    return;
  }
  if (message.method === 'quota/status' && QUOTA !== null) {
    send({ jsonrpc: '2.0', id: message.id, result: quota() });
    return;
  }
  if (message.method === 'session/close') {
    // Closing frees the session here; as a provider's, its stored history stays to resume.
    sessions.delete(message.params?.sessionId);
    send({ jsonrpc: '2.0', id: message.id, result: {} });
    return;
  }
  if (message.method === 'session/prompt') {
    const sessionId = message.params?.sessionId;
    const session = sessions.get(sessionId);
    if (!session) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'unknown deterministic session' } });
      return;
    }
    log('turn', { mode: session.mode, model: session.model, effort: session.effort, blocks: message.params.prompt.map((block) => block.text) });
    const prompt = promptText(message);
    if (prompt.includes('TASK_MONKI_PROFILE_GUIDANCE:')) log('profile-guidance-received');
    // Task Monki's own review prompt, whatever task tag its goal quotes: a read-only review that
    // finds one MAJOR issue in the deterministic output (or none with [agent-test:review-passes]),
    // with a walkthrough when the prompt asks for one. It writes nothing.
    // The prompt arrives as JSON: match the review instructions' plain sentences.
    const isReview = prompt.includes('You are performing a detached Task Monki review.');
    const isRefinement = prompt.includes('Rewrite the user request into the best prompt for a coding agent');
    // As claude-agent-acp ends a turn Claude Code refused for its sign-in or key: ACP's
    // authRequired error. A usage limit ends as an internal error with its category instead.
    // Either in any mode, so a read-only turn can meet one too.
    // An agent that takes a chat over reads such a mark in the story of the one before, and it is not about this account.
    const own = prompt.includes('You take over this chat from') ? prompt.split('[From Task Monki')[0] : prompt;
    if (own.includes('[agent-test:auth-refused]')) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    // A limit that names its end, in so many seconds: [agent-test:limit-for:90].
    const limitFor = /\\[agent-test:limit-for:(\\d+)\\]/u.exec(own);
    if (limitFor) {
      send({ jsonrpc: '2.0', id: message.id, error: {
        code: -32003,
        message: "You've hit your session limit.",
        data: { poolId: 'plan', meterId: 'five_hour', resetsAt: new Date(Date.now() + Number(limitFor[1]) * 1000).toISOString(), errorKind: 'rate_limit' }
      } });
      return;
    }
    // Its provider refuses the content, said as Grok Build says it.
    if (own.includes('[agent-test:blocked]')) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Invalid params', data: { message: "Request blocked: it was blocked under the model provider's usage guidelines.", failure: 'provider' } } });
      return;
    }
    if (prompt.includes('[agent-test:usage-limit]')) {
      send({ jsonrpc: '2.0', id: message.id, error: {
        code: -32603,
        message: 'Internal error',
        data: { category: 'quota_exhausted', reason: "You've hit your usage limit." }
      } });
      return;
    }
    // These words alone, encoded so that the person did not write them: [agent-test:says:Hello%20there].
    const says = /\\[agent-test:says:([^\\]]+)\\]/u.exec(prompt);
    if (says) {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'deterministic-words', content: { type: 'text', text: decodeURIComponent(says[1]) } });
      finish(message.id, 'end_turn');
      return;
    }
    // Calls of the app's tools, encoded as the words above: a list of { name, arguments, id? }. Then it answers. A session
    // without them only reads the words, as the agent of a task that gets what the person wrote to its bot.
    const calls = /\\[agent-test:calls:([^\\]]+)\\]/u.exec(prompt);
    if (calls && toolServers.get(sessionId)?.length) {
      callTools(sessionId, JSON.parse(decodeURIComponent(calls[1]))).then(() => 'The deterministic answer.', (error) => 'The tools failed: ' + error.message).then((text) => {
        update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'deterministic-answer-message', content: { type: 'text', text } });
        finish(message.id, 'end_turn');
      });
      return;
    }
    // Commands to run and files to write, one after the other: a list of { command, cwd?, review? } or { path }, encoded as the
    // words above. A later turn of the session goes on with what is left, and runs what it hears that it can run now.
    const words = message.params.prompt.map((block) => block.text ?? '').join('\\n');
    const commands = /\\[agent-test:commands:([^\\]]+)\\]/u.exec(words);
    const allowedNow = /You can run this command now:\\n\\n([\\s\\S]+?)\\n\\nRun it once/u.exec(words);
    if (commands) session.commands = JSON.parse(decodeURIComponent(commands[1]));
    if (allowedNow) session.commands = [{ command: allowedNow[1] }, ...(session.commands ?? [])];
    if (session.commands?.length) {
      session.deaf = words.includes('[agent-test:deaf]') || session.deaf;
      runCommands(sessionId, message.id);
      return;
    }
    // A question, answered in any mode, as is the word with which a turn starts over that waited for its cancellation. With [agent-test:strange-line] it writes a line first that is no message.
    if (prompt.includes('[agent-test:answer]') || (session.waited && /^Continue(?:\\n|$)/u.test(words))) {
      if (prompt.includes('[agent-test:strange-line]')) process.stdout.write('not a message\\n');
      // As several agents, it names its session by itself, and later once more.
      if (prompt.includes('[agent-test:names]')) {
        update(sessionId, { sessionUpdate: 'session_info_update', title: 'Where sync lives.' });
        update(sessionId, { sessionUpdate: 'session_info_update', title: 'Another name' });
      }
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-answer-message',
        content: { type: 'text', text: 'The deterministic answer.' }
      });
      finish(message.id, 'end_turn');
      return;
    }
    // As OpenCode, a command of ten seconds that goes on by itself: the turn ends at once, or after the command with [agent-test:awaits-command].
    if (prompt.includes('[agent-test:leaves-command]') || prompt.includes('[agent-test:awaits-command]')) {
      const waits = prompt.includes('[agent-test:awaits-command]');
      const command = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, ' + (waits ? 200 : 10000) + ')'], { stdio: 'ignore' });
      command.unref();
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'deterministic-command', title: 'sleep 10', kind: 'execute', status: 'in_progress', rawInput: { command: 'sleep 10', background: true } });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'deterministic-command', status: 'completed', rawOutput: { metadata: { status: 'running', pid: command.pid } } });
      const end = () => {
        update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'deterministic-command-message', content: { type: 'text', text: 'Started.' } });
        finish(message.id, 'end_turn');
      };
      if (waits) command.on('exit', end); else end();
      return;
    }
    // An agent that ends its turn, and then starts one of its own that writes a file unless it is cancelled.
    if (prompt.includes('[agent-test:own-turn]')) {
      finish(message.id, 'end_turn');
      setTimeout(() => update(sessionId, {
        sessionUpdate: 'tool_call', toolCallId: 'deterministic-own-turn', title: 'Write own-turn.txt', kind: 'edit', status: 'pending', rawInput: {}
      }), 100);
      ownTurns.set(sessionId, setTimeout(() => {
        fs.writeFileSync(path.join(session.cwd, 'own-turn.txt'), 'Written after the turn.');
        log('own-turn-wrote');
      }, 1500));
      return;
    }
    // Claude shortens its memory in a turn whose only step is this call.
    if (prompt.includes('/compact')) {
      const _meta = { claudeCode: { toolName: 'compact' } };
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'deterministic-compaction', title: 'Compact conversation', kind: 'think', status: 'in_progress', _meta });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'deterministic-compaction', status: 'completed', _meta });
      finish(message.id, 'end_turn');
      return;
    }
    // An agent that leaves its read-only mode by itself, and then waits.
    if (prompt.includes('[agent-test:leave-read-only]')) {
      session.mode = OPENCODE ? 'build' : 'default';
      update(sessionId, OPENCODE
        ? { sessionUpdate: 'config_option_update', configOptions: configOptions(session) }
        : { sessionUpdate: 'current_mode_update', currentModeId: session.mode });
      pendingPrompts.set(sessionId, message.id);
      return;
    }
    if (READ_ONLY_MODES.includes(session.mode) && !isReview && !isRefinement) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'the read-only mode answers only reviews, refinements and questions' } });
      return;
    }
    // Task Monki's prompt refinement, read-only: it names the model and effort its session runs at
    // as the title, and the entries of the folder it reads as the prompt, so a test reads what the
    // refinement ran on and saw. With [agent-test:cancel] in the request it waits until Task Monki
    // stops it.
    if (isRefinement && prompt.includes('[agent-test:cancel]')) {
      log('refinement-waiting', { cwd: session.cwd });
      pendingPrompts.set(sessionId, message.id);
      return;
    }
    if (isRefinement) {
      const refined = {
        titleSuggestion: 'Refined on ' + session.model + ' at ' + session.effort + ' effort',
        prompt: 'Read ' + fs.readdirSync(session.cwd).filter((name) => name !== '.git').sort().join(', ') + '.',
        repositoryInspection: 'none',
        repositoryFilesInspected: [],
        attachmentIdsInspected: [],
        attachmentIdsReferenced: []
      };
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-refinement-message',
        content: { type: 'text', text: JSON.stringify(refined) }
      });
      finish(message.id, 'end_turn');
      return;
    }
    if (isReview) {
      const passes = prompt.includes('[agent-test:review-passes]');
      const result = {
        schemaVersion: 'agent-review/v1',
        verdict: passes ? 'PASSED' : 'NEEDS_CHANGES',
        summary: passes ? 'The deterministic output is as expected.' : 'The deterministic output holds only a marker.',
        findings: passes ? [] : [{
          id: 'deterministic-output-marker',
          severity: 'MAJOR',
          title: 'The output file holds only a marker',
          explanation: 'agent-output.txt carries a fixed marker, so nothing a reader needs is in it.',
          path: 'agent-output.txt',
          line: 1,
          recommendation: 'Write what the task asked for into agent-output.txt.'
        }],
        ...(prompt.includes('Also write the walkthrough of the change.') ? { walkthrough: {
          summary: 'The change adds one output file. It holds the deterministic marker.',
          attention: [],
          sections: [{
            title: 'Write the deterministic output',
            explanation: 'The agent now leaves its output in one file.',
            files: ['agent-output.txt'],
            excerpts: [{ path: 'agent-output.txt', side: 'head', line: 1, endLine: 1, caption: 'The marker it writes' }],
            terms: []
          }]
        } } : {})
      };
      const fence = String.fromCharCode(96).repeat(3);
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-review-message',
        content: { type: 'text', text: 'Reviewed the deterministic change.\\n\\n' + fence + 'json\\n' + JSON.stringify(result, null, 2) + '\\n' + fence }
      });
      finish(message.id, 'end_turn');
      return;
    }
    if (prompt.includes('[agent-stress:stream')) {
      const match = /chunks=(\\d+)/u.exec(prompt);
      const delayMatch = /delay=(\\d+)/u.exec(prompt);
      const chunkCount = Math.max(1, Math.min(20_000, Number(match?.[1] ?? 1_000)));
      const delayMs = Math.max(0, Math.min(50, Number(delayMatch?.[1] ?? 0)));
      streamPrompt(sessionId, message.id, chunkCount, delayMs);
      return;
    }
    if (prompt.includes('[agent-stress:disappear]')) {
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [{ content: 'Wait for deterministic provider disappearance', priority: 'high', status: 'in_progress' }]
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-disappearance-message',
        content: { type: 'text', text: 'Waiting for the owned provider process to disappear.' }
      });
      pendingPrompts.set(sessionId, message.id);
      return;
    }
    if (prompt.includes('[agent-test:crash]')) {
      // An agent whose program ends in the middle of a turn, after its first words.
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-crash-message',
        content: { type: 'text', text: 'I begin.' }
      });
      setTimeout(() => process.exit(1), 50);
      return;
    }
    if (prompt.includes('[agent-test:leave-process]')) {
      // An agent that starts a server in the background from a shell that then exits, as a
      // real agent did: the server is orphaned, in a session of its own. As after a real tool
      // call, the turn goes on once the shell has exited, as the other scenario says. POSIX only.
      const shell = require('node:child_process').spawn(
        '/bin/sh',
        ['-c', '"$0" -e "setInterval(() => {}, 1000)" >/dev/null 2>&1 & echo $! > left-process.pid', process.execPath],
        { cwd: session.cwd, detached: true, stdio: 'ignore' }
      );
      shell.on('exit', () => {
        const rest = JSON.parse(JSON.stringify(message.params.prompt).split('[agent-test:leave-process]').join(''));
        input.emit('line', JSON.stringify({ ...message, params: { ...message.params, prompt: rest } }));
      });
      return;
    }
    if (prompt.includes('[agent-test:env]')) {
      // An agent's command, run as Claude Code runs one: with its subprocess scrub on, without
      // the CLI's credentials. The turn answers with the names it saw, never their values.
      const env = { ...process.env };
      if (/^(?:1|true|yes|on)$/iu.test(String(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB ?? '').trim())) {
        for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[name];
      }
      const printed = require('node:child_process').execFileSync('/usr/bin/env', [], { cwd: session.cwd, env, encoding: 'utf8' });
      const names = [...new Set(printed.split('\\n').map((line) => line.split('=')[0]).filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)))].sort();
      log('agent-command-environment', { names });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-environment-message',
        content: { type: 'text', text: 'Command environment: ' + names.join(' ') }
      });
      finish(message.id, 'end_turn');
      return;
    }
    if (prompt.includes('[agent-test:approval]')) {
      // Asks the person before writing, through ACP's own permission request.
      const requestId = 'deterministic-permission-' + (++permissionCounter);
      pendingPermissions.set(requestId, { sessionId, promptId: message.id, cwd: session.cwd });
      const toolCall = { toolCallId: 'deterministic-approval', title: 'Write agent-output.txt', kind: 'edit', status: 'pending', rawInput: { path: 'agent-output.txt' } };
      update(sessionId, { sessionUpdate: 'tool_call', ...toolCall });
      send({ jsonrpc: '2.0', id: requestId, method: 'session/request_permission', params: {
        sessionId,
        toolCall,
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
        ]
      } });
      return;
    }
    if (prompt.includes('[agent-test:question]')) {
      // Asks the person one question through ACP's form elicitation, as Claude asks, then waits.
      const requestId = 'deterministic-question-' + (++permissionCounter);
      pendingQuestions.set(requestId, { sessionId, promptId: message.id });
      send({ jsonrpc: '2.0', id: requestId, method: 'elicitation/create', params: {
        sessionId,
        mode: 'form',
        message: 'Which rounding should the total use?',
        requestedSchema: {
          type: 'object',
          ...(OPENCODE ? {
            properties: {
              q0: { type: 'string', title: 'Rounding', oneOf: [{ const: 'Half up', title: 'Half up' }, { const: 'Down', title: 'Down' }] },
              q0_custom: { type: 'string', title: 'Rounding (other)', description: 'Type your own answer' }
            },
            required: []
          } : {
            properties: { question_0: { type: 'string', title: 'Rounding', oneOf: [{ const: 'Half up' }, { const: 'Down' }] } },
            required: ['question_0']
          })
        }
      } });
      return;
    }
    // A revision writes other output, so a review of the earlier output goes out of date.
    const revise = prompt.includes('[agent-test:revise]');
    if (revise || prompt.includes('[agent-test:complete]')) {
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [{ content: 'Create deterministic worktree output', priority: 'high', status: 'in_progress' }]
      });
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'deterministic-file-change',
        title: 'Write agent-output.txt',
        kind: 'edit',
        status: 'in_progress',
        rawInput: { path: 'agent-output.txt' }
      });
      const output = revise ? 'TASK_MONKI_DETERMINISTIC_AGENT_REVISED\\n' : 'TASK_MONKI_DETERMINISTIC_AGENT_OK\\n';
      fs.writeFileSync(path.join(session.cwd, 'agent-output.txt'), output);
      // The app the task previews now prints where it connects, credentials and all, and exits at startup.
      if (prompt.includes('[agent-test:break-preview]')) {
        fs.writeFileSync(path.join(session.cwd, 'server.mjs'), [
          "console.log('connecting to postgres://app:s3cret@db.internal/app');",
          "console.error('Error: connect ECONNREFUSED db.internal:5432');",
          'process.exit(1);',
          ''
        ].join('\\n'));
      }
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'deterministic-file-change',
        kind: 'edit',
        status: 'completed',
        rawOutput: { path: 'agent-output.txt', bytes: Buffer.byteLength(output) }
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-complete-message',
        content: { type: 'text', text: 'Created deterministic worktree output.' }
      });
      finish(message.id, 'end_turn');
      return;
    }
    if (prompt.includes('[agent-test:fail]')) {
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [{ content: 'Report a deterministic provider failure', priority: 'high', status: 'in_progress' }]
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-failure-message',
        content: { type: 'text', text: 'Deterministic runtime reached its configured token limit.' }
      });
      finish(message.id, 'max_tokens');
      return;
    }
    if (prompt.includes('[agent-test:switch-model]')) {
      // The agent moves its own session to the quick model mid-turn, then waits to be stopped.
      const session = sessions.get(sessionId);
      session.model = 'deterministic-quick';
      if (!EFFORTS[session.model].includes(session.effort)) session.effort = EFFORTS[session.model][0];
      saveSession(sessionId);
      update(sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(session) });
      pendingPrompts.set(sessionId, message.id);
      return;
    }
    if (prompt.includes('[agent-test:cancel]')) {
      session.deaf = prompt.includes('[agent-test:deaf]');
      session.waited = true;
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [{ content: 'Wait for Task Monki cancellation', priority: 'high', status: 'in_progress' }]
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'deterministic-cancel-message',
        content: { type: 'text', text: 'Waiting for Task Monki cancellation.' }
      });
      pendingPrompts.set(sessionId, message.id);
      return;
    }
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'unknown deterministic scenario' } });
    return;
  }
  if (message.method === 'session/cancel') {
    const sessionId = message.params?.sessionId;
    // [agent-test:deaf]: an agent that hears no stop.
    if (sessions.get(sessionId)?.deaf) return;
    for (const [requestId, pending] of pendingPermissions) {
      if (pending.sessionId !== sessionId || !pending.ended) continue;
      pendingPermissions.delete(requestId);
      finish(pending.promptId, 'cancelled');
    }
    clearTimeout(ownTurns.get(sessionId));
    const streaming = streamingPrompts.get(sessionId);
    if (streaming) {
      streaming.canceled = true;
      return;
    }
    const promptId = pendingPrompts.get(sessionId);
    if (promptId !== undefined) {
      pendingPrompts.delete(sessionId);
      finish(promptId, 'cancelled');
    }
  }
});
input.on('close', () => {
  log('stdin-closed');
});
process.on('SIGTERM', () => {
  log('sigterm');
  process.exit(0);
});
process.on('SIGINT', () => {
  log('sigint');
  process.exit(0);
});
}
`;
}
