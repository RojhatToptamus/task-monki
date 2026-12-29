import { BOT_CLIENT_TOOLS, CHAT_CLIENT_TOOLS } from '../clientTools/ClientToolSets';

/** The OpenCode agent that Task Monki's reviews, refinements, side chats and chats without a task run in: one that Task Monki adds. */
export const OPENCODE_READ_ONLY_MODE = 'task-monki-read-only';
/** OpenCode's own read-only agent, in which the Preview conversation runs: it can also ask the person. */
export const OPENCODE_PREVIEW_MODE = 'plan';
/** The OpenCode agent that speaks for a bot, which Task Monki adds too. */
export const OPENCODE_BOT_MODE = 'task-monki-bot';
/** OpenCode's own agent for work, in which every other turn runs. */
export const OPENCODE_ASKING_MODE = 'build';

interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: 'allow' | 'ask' | 'deny';
}

const rules = (effect: OpenCodePermissionRule['effect'], actions: readonly string[]): OpenCodePermissionRule[] =>
  actions.map((action) => ({ action, resource: '*', effect }));

/** Where the app keeps what the person gave. A session opens with its own task's folder as an additional one. */
const GIVEN_FILES = '*/attachments/tasks/*';

/** Reads inside the worktree. A file that may hold secrets keeps OpenCode's own question. */
const READS: readonly OpenCodePermissionRule[] = [
  ...rules('allow', ['read', 'glob', 'grep', 'skill']),
  { action: 'read', resource: '*.env', effect: 'ask' },
  { action: 'read', resource: '*.env.*', effect: 'ask' },
  { action: 'read', resource: '*.env.example', effect: 'allow' }
];

/**
 * Without these rules OpenCode asks for nothing: Task Monki's access policy decides each answer, so it
 * needs each question. The last match wins.
 *
 * Denied, and so not offered to the model:
 * - `subagent` always works in the background, and a turn ends without waiting for it. The worktree would
 *   change after the turn's end.
 * - `execute` runs scripts that call other tools. Without it, each tool is called, and asked for, by its name.
 * - `opencode_*`, `automation*` and `machine*` manage OpenCode itself, and most of them ask for nothing: they
 *   start and stop other sessions, make worktrees, move a session, and repeat work on a schedule.
 * - `generate_*` spends money on what Task Monki cannot judge.
 */
const ASKING_RULES: readonly OpenCodePermissionRule[] = [
  ...rules('ask', ['*']),
  ...READS,
  ...rules('allow', ['question', 'todowrite', 'webfetch', 'websearch']),
  ...rules('deny', ['subagent', 'execute', 'opencode_*', 'automation*', 'machine*', 'generate_*']),
  // The files that the person gave stay as they are, in every access.
  { action: 'edit', resource: GIVEN_FILES, effect: 'deny' }
];

/**
 * Nothing here asks: OpenCode ends a turn whose question is declined, and nobody answers one in these turns.
 * A chat without a task has Task Monki's tools for other chats; no other of these turns gets one.
 */
const READ_ONLY_RULES: readonly OpenCodePermissionRule[] = [
  ...rules('deny', ['*']),
  ...rules('allow', ['read', 'glob', 'grep', 'skill', `${CHAT_CLIENT_TOOLS.mcpServerName}_*`]),
  // A file that may hold secrets is read only after a question, and here nobody answers one.
  { action: 'read', resource: '*.env', effect: 'deny' },
  { action: 'read', resource: '*.env.*', effect: 'deny' },
  { action: 'read', resource: '*.env.example', effect: 'allow' }
];

/** A bot has the app's tools for it and nothing of OpenCode. */
const BOT_RULES: readonly OpenCodePermissionRule[] = [...rules('deny', ['*']), ...rules('allow', [`${BOT_CLIENT_TOOLS.mcpServerName}_*`])];

/** The person can answer in the Preview conversation: a question, a read outside the worktree, and Task Monki's own tools. */
const PREVIEW_RULES: readonly OpenCodePermissionRule[] = [
  ...rules('deny', ['*']),
  ...READS,
  ...rules('allow', ['question']),
  ...rules('ask', ['external_directory', 'task-monki-*'])
];

/** Offered in every folder, whatever the person's or the repository's configuration hides. */
const OFFERED = { mode: 'primary', hidden: false, disabled: false } as const;

/**
 * What Task Monki adds to the person's OpenCode configuration, for its own processes alone. OpenCode reads it
 * after the person's and the repository's files, and each agent's rules after the rules for all, so no
 * repository can turn the questions off for the agents that Task Monki's turns run in. An organization's
 * managed settings still come last. The person's own `deny` rules are asked for instead.
 */
export const OPENCODE_CONFIG = {
  update: 'disable',
  permissions: ASKING_RULES,
  agents: {
    [OPENCODE_ASKING_MODE]: { ...OFFERED, permissions: ASKING_RULES },
    [OPENCODE_PREVIEW_MODE]: { ...OFFERED, permissions: PREVIEW_RULES },
    [OPENCODE_READ_ONLY_MODE]: {
      ...OFFERED,
      description: 'Reads the repository for Task Monki and changes nothing.',
      permissions: READ_ONLY_RULES
    },
    [OPENCODE_BOT_MODE]: {
      ...OFFERED,
      description: 'Speaks for a bot of Task Monki.',
      // Any words here take the place of OpenCode's own. One process speaks for every bot, so the rules of each stand in its session.
      prompt: 'The first block of the first message holds your rules.',
      permissions: BOT_RULES
    }
  }
} as const;

/** What each OpenCode process gets beside the host's environment: Task Monki's configuration, and no update of the program under it. */
export const OPENCODE_ENVIRONMENT: Readonly<Record<string, string>> = {
  OPENCODE_CONFIG_CONTENT: JSON.stringify(OPENCODE_CONFIG),
  OPENCODE_DISABLE_AUTOUPDATE: 'true'
};

/**
 * What the process that only reads gets besides: nothing of the repository's own configuration. A plugin in
 * `.opencode` is code that OpenCode runs as it opens a session, as the person and past every rule above. To
 * review somebody else's branch must not run their code.
 */
export const OPENCODE_READING_ENVIRONMENT: Readonly<Record<string, string>> = {
  OPENCODE_CONFIG_PROJECT_DISABLE: 'true'
};
