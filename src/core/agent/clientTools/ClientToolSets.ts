import type { AgentRunMode } from '../../../shared/agent';
import { INSPECT_DESIGN_TOOL_DEFINITION } from '../../design/DesignClientToolContract';
import {
  INSPECT_PREVIEW_TOOL_DEFINITION,
  PROPOSE_PREVIEW_CONFIGURATION_TOOL_DEFINITION
} from '../../preview/agent/PreviewClientToolContract';
import { BOT_TOOL_DEFINITIONS } from '../../bot/BotToolContract';
import { CHAT_TOOL_DEFINITIONS } from '../../chat/ChatToolContract';
import type { ClientToolSet } from './ClientToolContract';

/** The Design agent verifies its candidate in the app browser. */
export const DESIGN_CLIENT_TOOLS = defineClientToolSet({
  id: 'design',
  label: 'Design',
  modes: ['DESIGN'],
  purposes: ['TASK_DESIGN'],
  sessionRole: 'PRIMARY',
  definitions: [INSPECT_DESIGN_TOOL_DEFINITION],
  mcpServerName: 'task-monki-design-tools'
});

/** The Preview agent reads preview state and submits configuration proposals for review. */
export const PREVIEW_CLIENT_TOOLS = defineClientToolSet({
  id: 'preview',
  label: 'Preview',
  modes: ['PREVIEW'],
  purposes: ['TASK_PREVIEW'],
  sessionRole: 'PREVIEW',
  definitions: [INSPECT_PREVIEW_TOOL_DEFINITION, PROPOSE_PREVIEW_CONFIGURATION_TOOL_DEFINITION],
  mcpServerName: 'task-monki-preview-tools'
});

/** The agent of a task's own chat finds, reads and asks the other chats of its repository. */
export const CHAT_CLIENT_TOOLS = defineClientToolSet({
  id: 'chats',
  label: 'Chat',
  modes: ['IMPLEMENTATION', 'FOLLOW_UP', 'ANALYSIS'],
  purposes: ['TASK_IMPLEMENTATION', 'TASK_FOLLOW_UP', 'TASK_ANALYSIS'],
  sessionRole: 'PRIMARY',
  definitions: CHAT_TOOL_DEFINITIONS,
  mcpServerName: 'task-monki-chat-tools'
});

/** All that a bot can do. Its sessions have these tools and no others, not even those of their agent. */
export const BOT_CLIENT_TOOLS = defineClientToolSet({
  id: 'bot',
  label: 'Bot',
  modes: ['BOT'],
  purposes: ['TASK_BOT'],
  sessionRole: 'PRIMARY',
  definitions: BOT_TOOL_DEFINITIONS,
  mcpServerName: 'task-monki-bot-tools'
});

export const CLIENT_TOOL_SETS = [DESIGN_CLIENT_TOOLS, PREVIEW_CLIENT_TOOLS, CHAT_CLIENT_TOOLS, BOT_CLIENT_TOOLS] as const;

/** Which app-owned tools a run of this mode may call; most modes get none. */
export function clientToolSetForMode(mode: AgentRunMode): ClientToolSet | undefined {
  return CLIENT_TOOL_SETS.find((set) => set.modes.includes(mode));
}

export function clientToolSet(id: ClientToolSet['id']): ClientToolSet {
  return CLIENT_TOOL_SETS.find((set) => set.id === id)!;
}

/** Whether any set defines a tool with this name; the adapters use it to recognize provider calls cheaply. */
export function isClientToolName(name: string): boolean {
  return CLIENT_TOOL_SETS.some((set) => set.tools.includes(name));
}

function defineClientToolSet(set: Omit<ClientToolSet, 'tools'>): ClientToolSet {
  return { ...set, tools: set.definitions.map((definition) => definition.name) };
}
