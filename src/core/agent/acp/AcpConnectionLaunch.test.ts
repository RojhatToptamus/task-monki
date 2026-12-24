import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConnectionLaunch } from '../AgentRuntimeAdapter';
import { CLAUDE_AGENT_ACP_PROFILE, GROK_ACP_PROFILE } from './AcpRuntimeProfiles';
import { acpLaunchEnvironment } from './AcpStdioSupervisor';
import {
  acpConnectionLaunch,
  claudeConnectionSessionMeta,
  findPersonalClaudeCode,
  profileArgvOfLaunch,
  resolveBundledAcpRuntime
} from './AcpConnectionLaunch';
import { accountHashOf, claudeConnectionAccount, claudePlanLabel, grokAccountOfModels, parseClaudeAuthStatus } from './AcpConnectionAccounts';
import { claudeSubscriptionSignInArgs } from './AcpTerminalSignIn';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-connection-'));
  directories.push(directory);
  return directory;
}

/** A host whose environment holds every kind of Claude credential and switch a person may have. */
const HOST: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/person',
  ANTHROPIC_API_KEY: 'host-api-key',
  ANTHROPIC_AUTH_TOKEN: 'host-auth-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth-token',
  ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
  ANTHROPIC_CUSTOM_HEADERS: 'x-bill-to: someone',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  AWS_ACCESS_KEY_ID: 'host-aws-id',
  AWS_SECRET_ACCESS_KEY: 'host-aws-secret',
  GOOGLE_APPLICATION_CREDENTIALS: '/Users/person/gcp.json',
  ANTHROPIC_MODEL: 'host-model',
  CLAUDE_CONFIG_DIR: '/Users/person/.claude',
  HTTPS_PROXY: 'http://proxy.example.invalid:8080'
};

const FORBIDDEN_ON_A_CONNECTION = [
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'ANTHROPIC_MODEL'
];

async function launchEnvironment(launch: AgentConnectionLaunch) {
  const preparation = await acpConnectionLaunch(CLAUDE_AGENT_ACP_PROFILE, launch);
  return {
    preparation,
    env: acpLaunchEnvironment({
      environment: HOST,
      policy: preparation.environmentPolicy!,
      preparation
    })
  };
}

describe("a Claude connection's process environment (contract @v3)", () => {
  // A plan connection's process inherits no key, token, endpoint or provider switch of the
  // person's: its turns would bill something else than the plan the person connected.
  it('gives a plan connection its own folder and none of the host\'s credentials, endpoints or switches', async () => {
    const { env, preparation } = await launchEnvironment({
      connectionId: 'conn-plan',
      kind: 'claude-plan',
      home: '/profile/connections/conn-plan'
    });
    expect(preparation.environmentPolicy?.contractId).toBe('task-monki/claude-agent-acp-environment@v3');
    expect(env.CLAUDE_CONFIG_DIR).toBe('/profile/connections/conn-plan');
    // HOME stays the person's, so macOS keeps the sign-in in the Keychain under the folder's name.
    expect(env.HOME).toBe('/Users/person');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    for (const name of FORBIDDEN_ON_A_CONNECTION) expect(env).not.toHaveProperty(name);
    expect(env.HTTPS_PROXY).toBe(HOST.HTTPS_PROXY);
    expect(preparation.sensitiveValues ?? []).toEqual([]);
  });

  // Never the host's key, never two keys, and never a key kept from an earlier launch: a replaced
  // key takes effect.
  it('gives a key connection exactly its own key, read again for every launch, with the subprocess scrub on', async () => {
    const keys = ['task-monki-test-key-first', 'task-monki-test-key-second'];
    let reads = 0;
    const launch: AgentConnectionLaunch = {
      connectionId: 'conn-key',
      kind: 'anthropic-key',
      home: '/profile/connections/conn-key',
      readKey: async () => keys[reads++]!
    };
    const first = await launchEnvironment(launch);
    const second = await launchEnvironment(launch);
    expect(first.env.ANTHROPIC_API_KEY).toBe(keys[0]);
    expect(second.env.ANTHROPIC_API_KEY).toBe(keys[1]);
    expect(Object.values(second.env).filter((value) => value === keys[1])).toHaveLength(1);
    expect(Object.values(second.env)).not.toContain('host-api-key');
    expect(second.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1');
    expect(second.env.CLAUDE_CONFIG_DIR).toBe('/profile/connections/conn-key');
    for (const name of FORBIDDEN_ON_A_CONNECTION) expect(second.env).not.toHaveProperty(name);
    expect(second.preparation.sensitiveValues).toEqual([keys[1]]);
  });

  it('keeps the system connection on the host\'s own setup', () => {
    const env = acpLaunchEnvironment({ environment: HOST, policy: CLAUDE_AGENT_ACP_PROFILE.environmentPolicy });
    expect(CLAUDE_AGENT_ACP_PROFILE.environmentPolicy.contractId).toBe('task-monki/claude-agent-acp-environment@v3');
    expect(env.ANTHROPIC_API_KEY).toBe('host-api-key');
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe('1');
    expect(env.CLAUDE_CONFIG_DIR).toBe('/Users/person/.claude');
  });

  it('refuses a connection it cannot run, saying no key', async () => {
    await expect(acpConnectionLaunch(CLAUDE_AGENT_ACP_PROFILE, { connectionId: 'system:claude-agent-acp', kind: 'system' }))
      .rejects.toThrow(/cannot run a system connection/u);
    await expect(acpConnectionLaunch(CLAUDE_AGENT_ACP_PROFILE, { connectionId: 'conn-plan', kind: 'claude-plan' }))
      .rejects.toThrow(/folder of its own/u);
    await expect(acpConnectionLaunch(CLAUDE_AGENT_ACP_PROFILE, { connectionId: 'conn-key', kind: 'anthropic-key', home: '/h' }))
      .rejects.toThrow(/no key/u);
    const unusable = acpConnectionLaunch(CLAUDE_AGENT_ACP_PROFILE, {
      connectionId: 'conn-key', kind: 'anthropic-key', home: '/h', readKey: async () => 'secret-value\nsecond-line'
    });
    await expect(unusable).rejects.toThrow(/not usable/u);
    await expect(unusable.catch((error: Error) => error.message)).resolves.not.toContain('secret-value');
  });
});

describe("a Grok connection's process environment", () => {
  const GROK_HOST: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/person',
    XAI_API_KEY: 'host-xai-key',
    GROK_API_KEY: 'host-grok-key',
    XAI_BASE_URL: 'https://proxy.example.invalid',
    GROK_HOME: '/Users/person/.grok'
  };

  // A Grok connection never signs in into the person's own Grok home, runs on their xAI key, or reads
  // the MCP servers of their other tools (which may carry tokens) through their HOME.
  it('keeps a plan in its own folder as GROK_HOME and HOME, and gives a key exactly its key', async () => {
    const plan = await acpConnectionLaunch(GROK_ACP_PROFILE, { connectionId: 'conn-grok', kind: 'grok-plan', home: '/profile/connections/conn-grok' });
    const planEnv = acpLaunchEnvironment({ environment: GROK_HOST, policy: plan.environmentPolicy!, preparation: plan });
    expect(planEnv.GROK_HOME).toBe('/profile/connections/conn-grok');
    expect(planEnv.HOME).toBe('/profile/connections/conn-grok');
    for (const name of ['XAI_API_KEY', 'GROK_API_KEY', 'XAI_BASE_URL']) expect(planEnv).not.toHaveProperty(name);
    const key = await acpConnectionLaunch(GROK_ACP_PROFILE, {
      connectionId: 'conn-xai', kind: 'xai-key', home: '/profile/connections/conn-xai', readKey: async () => 'task-monki-test-xai-key'
    });
    const keyEnv = acpLaunchEnvironment({ environment: GROK_HOST, policy: key.environmentPolicy!, preparation: key });
    expect(keyEnv.XAI_API_KEY).toBe('task-monki-test-xai-key');
    expect(keyEnv).not.toHaveProperty('GROK_API_KEY');
    expect(key.sensitiveValues).toEqual(['task-monki-test-xai-key']);
  });

  it("reads the account from the first line `grok models` prints", () => {
    const models = '\n\nDefault model: grok-4.7\n';
    expect(grokAccountOfModels({ stdout: `You are logged in with Person@Example.test.${models}` }, 'grok-plan')).toEqual({
      signedIn: true, account: { label: 'Person@Example.test' }, accountHash: accountHashOf('person@example.test')
    });
    expect(grokAccountOfModels({ stdout: `You are not authenticated.${models}` }, 'grok-plan')).toEqual({ signedIn: false });
    expect(grokAccountOfModels({ stdout: `You are using XAI_API_KEY.${models}` }, 'grok-plan')).toEqual({ signedIn: false });
    expect(grokAccountOfModels({ stdout: `You are using XAI_API_KEY.${models}` }, 'system')).toEqual({ signedIn: true, account: { label: 'xAI API key' } });
    expect(grokAccountOfModels({ stdout: 'error: could not reach the model list' }, 'system')).toBeUndefined();
  });
});

describe("a Claude connection's pinned settings", () => {
  // A repository's .claude/settings.json could otherwise move a connection's endpoint, provider or
  // sign-in, so that its turns bill another account than the connection's.
  it('pins the endpoint, every provider switch, the key helper and the login method in both tiers a repository cannot reach', () => {
    const plan = claudeConnectionSessionMeta('claude-plan') as { claudeCode: { options: Record<string, Record<string, unknown>> } };
    for (const tier of ['settings', 'managedSettings']) {
      const settings = plan.claudeCode.options[tier]!;
      expect(settings.forceLoginMethod).toBe('claudeai');
      expect(settings.apiKeyHelper).toBe('');
      expect(settings.env).toMatchObject({
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
        CLAUDE_CODE_USE_BEDROCK: '0',
        CLAUDE_CODE_USE_VERTEX: '0',
        CLAUDE_CODE_USE_FOUNDRY: '0',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        CLAUDE_CODE_OAUTH_TOKEN: ''
      });
    }
    const key = claudeConnectionSessionMeta('anthropic-key') as { claudeCode: { options: { settings: Record<string, unknown> } } };
    expect(key.claudeCode.options.settings.forceLoginMethod).toBe('console');
    expect(key.claudeCode.options.settings.env).toMatchObject({ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
    expect(key.claudeCode.options.settings.env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

});

describe("a Claude connection's account and sign-in method", () => {
  it('reads Claude Code\'s auth status: the email as the label, the plan, and a hash of the email', () => {
    const status = parseClaudeAuthStatus(`{
  "loggedIn": true,
  "authMethod": "claude.ai",
  "email": "Person@Example.test",
  "subscriptionType": "max",
  "planTier": "max_20x"
}\n`);
    expect(status).toEqual({ loggedIn: true, authMethod: 'claude.ai', email: 'Person@Example.test', subscriptionType: 'max', planTier: 'max_20x' });
    expect(claudePlanLabel(status!)).toBe('Max 20x');
    expect(claudePlanLabel({ subscriptionType: 'team' })).toBe('Team');
    expect(accountHashOf('Person@Example.test')).toBe(accountHashOf('person@example.test'));
    expect(accountHashOf('person@example.test')).toMatch(/^[0-9a-f]{64}$/u);
    expect(parseClaudeAuthStatus('Not logged in.')).toBeUndefined();
  });

  // The system connection is the person's own setup: a key in their environment or a cloud provider
  // may pay for it. A plan connection never counts a Console sign-in as its plan.
  it('says what pays for each kind: a plan alone for a plan, the key for a key, whatever the person set up for the system', () => {
    const plan = { loggedIn: true, authMethod: 'claude.ai', email: 'p@example.test', subscriptionType: 'pro' };
    const key = { loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' };
    const bedrock = { loggedIn: true, authMethod: 'none', apiProvider: 'bedrock' };
    expect(claudeConnectionAccount(plan, 'system')).toMatchObject({ signedIn: true, account: { label: 'p@example.test', plan: 'Pro' } });
    expect(claudeConnectionAccount(key, 'system')).toEqual({ signedIn: true, account: { label: 'Anthropic API key' } });
    expect(claudeConnectionAccount(bedrock, 'system')).toEqual({ signedIn: true, account: { label: 'Amazon Bedrock' } });
    expect(claudeConnectionAccount({ loggedIn: false }, 'system')).toEqual({ signedIn: false });
    expect(claudeConnectionAccount(key, 'claude-plan')).toEqual({ signedIn: false });
    expect(claudeConnectionAccount(key, 'anthropic-key')).toEqual({ signedIn: true });
  });

  // The agent's own executable is not kept either: for a bundled adapter it is the app's binary
  // without its Node switch.
  it('takes only a sign-in\'s CLI arguments from the agent, never the command it names', () => {
    const offered = [{
      id: 'claude-ai-login',
      type: 'terminal',
      args: ['--cli', 'auth', 'login', '--claudeai'],
      _meta: { 'terminal-auth': { command: '/Applications/Task Monki.app/Contents/MacOS/Task Monki', args: ['/app/claude-agent-acp/dist/index.js', '--cli', 'auth', 'login', '--claudeai'] } }
    }];
    expect(claudeSubscriptionSignInArgs(offered, 'claude-ai-login')).toEqual(['--cli', 'auth', 'login', '--claudeai']);
    expect(claudeSubscriptionSignInArgs([{ id: 'console-login', args: ['--cli', 'auth', 'login', '--console'] }], 'claude-ai-login')).toBeUndefined();
    expect(claudeSubscriptionSignInArgs([{ id: 'claude-ai-login', args: ['--cli', 'mcp', 'add', 'x'] }], 'claude-ai-login')).toBeUndefined();
    expect(claudeSubscriptionSignInArgs([{ id: 'claude-ai-login', args: ['--cli', 'auth', 'login', '; rm -rf /'] }], 'claude-ai-login')).toBeUndefined();
  });
});

describe('the bundled runtime', () => {
  it('runs the bundled adapter through its loader on the app\'s binary as Node, its version its package\'s', async () => {
    const directory = await temporaryDirectory();
    const entry = path.join(directory, 'claude-agent-acp', 'dist', 'index.js');
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, '');
    await fs.writeFile(path.join(directory, 'claude-agent-acp', 'package.json'), JSON.stringify({ version: '0.119.2' }));
    const loader = path.join(directory, 'claude-agent-acp-loader.mjs');
    await fs.writeFile(loader, '');
    const runtime = await resolveBundledAcpRuntime(CLAUDE_AGENT_ACP_PROFILE, { node: process.execPath, loader, adapterEntry: entry });
    expect(runtime).toMatchObject({
      executable: process.execPath,
      version: '0.119.2',
      bundled: true,
      launchPrefixArgv: [loader, entry],
      launchEnvironment: { ELECTRON_RUN_AS_NODE: '1' }
    });
    expect(profileArgvOfLaunch([loader, entry])).toEqual([]);
    expect(profileArgvOfLaunch(['--no-auto-update', 'agent', 'stdio'])).toEqual(['--no-auto-update', 'agent', 'stdio']);
    await expect(resolveBundledAcpRuntime(CLAUDE_AGENT_ACP_PROFILE, { node: process.execPath, loader, adapterEntry: `${entry}.missing` }))
      .rejects.toThrow(/missing from this build/u);
  });

  it('finds the person\'s own Claude Code on their PATH without running it', async () => {
    const directory = await temporaryDirectory();
    const [notExecutable, folder, own] = ['a', 'b', 'c'].map((name) => path.join(directory, name));
    for (const each of [notExecutable!, folder!, own!]) await fs.mkdir(each);
    const windows = process.platform === 'win32';
    const command = windows ? 'claude.exe' : 'claude';
    // Windows tells an executable by its extension, POSIX by its mode.
    await fs.writeFile(path.join(notExecutable!, windows ? 'claude.ps1' : 'claude'), '', { mode: 0o644 });
    await fs.mkdir(path.join(folder!, command));
    const ran = path.join(directory, 'ran');
    await fs.writeFile(path.join(own!, command), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    const found = await findPersonalClaudeCode({ PATH: ['relative/bin', notExecutable, folder, own].join(path.delimiter) });
    expect(found).toBe(path.join(own!, command));
    await expect(fs.access(ran)).rejects.toThrow();
    expect(await findPersonalClaudeCode({ PATH: notExecutable })).toBeUndefined();
  });

  // npm puts `claude.cmd` on the PATH, and the adapter starts the `claude.exe` in its package.
  it.runIf(process.platform === 'win32')('finds a Claude Code that npm installed on Windows', async () => {
    const directory = await temporaryDirectory();
    await fs.writeFile(path.join(directory, 'claude.cmd'), '');
    expect(await findPersonalClaudeCode({ PATH: directory })).toBe(path.join(directory, 'claude.cmd'));
  });
});
