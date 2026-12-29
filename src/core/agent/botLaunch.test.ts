import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import { writeNodeExecutable } from '../../testSupport/fakeExecutable';
import { testDirectory } from '../../testSupport/testDirectory';
import { acpCapabilities, ACP_RUNTIME_PROFILES } from './acp/AcpRuntimeProfiles';
import { prepareCodexBotHome } from './codex/codexBotHome';
import { codexCapabilities } from './codex/codexCapabilities';

/** A Codex that names one model as the real one does, and says in whose home it was asked. */
async function codex(signIn?: string) {
  const root = await testDirectory('task-monki-bot-launch-');
  const [person, home] = [path.join(root, 'person'), path.join(root, 'bot', 'codex', 'system-codex')];
  await fs.mkdir(person);
  await fs.writeFile(path.join(person, 'AGENTS.md'), 'A rule of the person.');
  if (signIn) await fs.writeFile(path.join(person, 'auth.json'), signIn);
  const executable = await writeNodeExecutable(root, 'codex', `
if (process.argv.slice(2).join(' ') !== 'debug models') process.exit(2);
console.log(JSON.stringify({ models: [{ slug: 'a-model', tool_mode: 'code_mode_only', apply_patch_tool_type: 'freeform', experimental_supported_tools: ['clock'], multi_agent_version: 'v2', asked_in: process.env.CODEX_HOME }] }));
`);
  const prepare = (from: string | undefined = person) => prepareCodexBotHome({ home, executable, environment: { ...process.env, CODEX_HOME: person }, ...(from ? { signInFrom: from } : {}) });
  return { person, home, prepare };
}

describe('the home in which Codex speaks for the bots', () => {
  it('has a link to the sign-in, so that a renewed one counts at once, and nothing else of the person', async () => {
    const s = await codex('first');
    const configuration = await s.prepare();
    expect((await fs.readdir(s.home)).sort()).toEqual(['auth.json', 'models.json']);
    await fs.writeFile(path.join(s.person, 'auth.json'), 'renewed');
    expect(await fs.readFile(path.join(s.home, 'auth.json'), 'utf8')).toBe('renewed');
    // The next start finds it as the last one left it.
    expect(await s.prepare()).toEqual(configuration);
    expect(configuration).toEqual([`model_catalog_json=${JSON.stringify(path.join(s.home, 'models.json'))}`]);
  });

  it('names Codex\'s models without the tools that each brings, and with the app\'s own as tools', async () => {
    const s = await codex('signed in');
    await s.prepare();
    expect(JSON.parse(await fs.readFile(path.join(s.home, 'models.json'), 'utf8'))).toEqual({
      models: [{ slug: 'a-model', tool_mode: 'direct', apply_patch_tool_type: null, experimental_supported_tools: [], multi_agent_version: 'disabled', asked_in: s.home }]
    });
  });

  it('refuses a sign-in that Codex keeps elsewhere, and needs none for a key', async () => {
    const s = await codex();
    await expect(s.prepare()).rejects.toThrow('Codex keeps this sign-in outside of its folder');
    await s.prepare('');
    expect(await fs.readdir(s.home)).toEqual(['models.json']);
  });
});

it('offers for a bot only an agent that showed that it takes the app\'s rules and tools alone', () => {
  const supported = (capabilities: Parameters<typeof projectAgentExecutionSupport>[0]) => projectAgentExecutionSupport(capabilities, 'BOT').supported;
  expect(Object.fromEntries(ACP_RUNTIME_PROFILES.map((profile) => [profile.descriptor.id, supported(acpCapabilities(profile, { platform: 'darwin' }))])))
    .toEqual({ 'claude-agent-acp': true, opencode: false, 'grok-acp': false, 'antigravity-acp': false });
  expect([supported(codexCapabilities()), supported(codexCapabilities({ noBots: 'No.' }))]).toEqual([true, false]);
});
