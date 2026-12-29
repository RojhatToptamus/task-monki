import { describe, expect, it } from 'vitest';
import { BOT_CLIENT_TOOLS, CHAT_CLIENT_TOOLS, DESIGN_CLIENT_TOOLS, PREVIEW_CLIENT_TOOLS } from '../clientTools/ClientToolSets';
import { OPENCODE_CONFIG, OPENCODE_ENVIRONMENT } from './AcpOpenCodeLaunch';
import { OPENCODE_ACP_PROFILE } from './AcpRuntimeProfiles';

/** OpenCode's own answer: the last rule that matches, over the rules that allow everything by default. */
function effect(agent: keyof typeof OPENCODE_CONFIG.agents, action: string, resource = 'src/index.ts'): string {
  const matches = (pattern: string, value: string) =>
    new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`, 'su').test(value);
  const rules = [{ action: '*', resource: '*', effect: 'allow' }, ...OPENCODE_CONFIG.permissions, ...OPENCODE_CONFIG.agents[agent].permissions];
  return rules.reverse().find((rule) => matches(rule.action, action) && matches(rule.resource, resource))!.effect;
}

describe('the rules that Task Monki starts OpenCode with', () => {
  // OpenCode allows everything by itself, and a turn ends while its subagents still write.
  it('asks before work in a task, and offers nothing that outlives the turn or reaches other sessions', () => {
    expect(['shell', 'edit', 'external_directory', 'a-server_of-the-person'].map((action) => effect('build', action))).toEqual(['ask', 'ask', 'ask', 'ask']);
    expect(['read', 'glob', 'grep', 'question', 'webfetch'].map((action) => effect('build', action))).toEqual(['allow', 'allow', 'allow', 'allow', 'allow']);
    expect(effect('build', 'read', 'config/.env')).toBe('ask');
    expect(effect('build', 'edit', '/profile/storage/files/task/attachments/tasks/task-1/file-1.txt')).toBe('deny');
    expect(['subagent', 'execute', 'opencode_session_prompt', 'opencode_worktree_create', 'automation_create', 'machine_copy'].map((action) => effect('build', action)))
      .toEqual(['deny', 'deny', 'deny', 'deny', 'deny', 'deny']);
  });

  it('only reads in a review, without a question that nobody answers', () => {
    expect(['read', 'grep'].map((action) => effect('task-monki-read-only', action))).toEqual(['allow', 'allow']);
    expect(['.env', 'config/.env.local', '.env.example'].map((file) => effect('task-monki-read-only', 'read', file))).toEqual(['deny', 'deny', 'allow']);
    expect(['shell', 'edit', 'question', 'external_directory', 'webfetch', 'subagent'].map((action) => effect('task-monki-read-only', action)))
      .toEqual(['deny', 'deny', 'deny', 'deny', 'deny', 'deny']);
  });

  it('lets the Preview conversation ask the person and call Task Monki\'s tools, and change nothing', () => {
    expect(['shell', 'edit', 'webfetch', 'subagent'].map((action) => effect('plan', action))).toEqual(['deny', 'deny', 'deny', 'deny']);
    expect(['question', 'external_directory'].map((action) => effect('plan', action))).toEqual(['allow', 'ask']);
    // Asked for, so that a tool of one session is not another session's in the same folder.
    for (const [agent, set] of [['plan', PREVIEW_CLIENT_TOOLS], ['build', DESIGN_CLIENT_TOOLS]] as const) {
      expect(set.tools.map((tool) => effect(agent, `${set.mcpServerName}_${tool}`))).toEqual(set.tools.map(() => 'ask'));
    }
  });

  it('lets a bot call the app\'s tools for it, and nothing of OpenCode or of another chat', () => {
    expect(effect('task-monki-bot', `${BOT_CLIENT_TOOLS.mcpServerName}_start_task`)).toBe('allow');
    expect(['read', 'grep', 'skill', 'shell', 'edit', 'question', 'todowrite', 'webfetch', 'subagent', 'external_directory', 'a-server_of-the-person', `${CHAT_CLIENT_TOOLS.mcpServerName}_read_chat`]
      .filter((action) => effect('task-monki-bot', action) !== 'deny')).toEqual([]);
    // OpenCode puts its own instructions before an agent without any.
    expect(OPENCODE_CONFIG.agents['task-monki-bot'].prompt).not.toBe('');
  });

  it('sets the configuration itself, never the host\'s', () => {
    expect(JSON.parse(OPENCODE_ENVIRONMENT.OPENCODE_CONFIG_CONTENT!)).toEqual(OPENCODE_CONFIG);
    expect(OPENCODE_ACP_PROFILE.environmentPolicy.allowedKeys).not.toContain('OPENCODE_CONFIG_CONTENT');
  });
});
