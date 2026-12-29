/**
 * Names of the tools Task Monki itself serves to agents, and how the UI describes a call to each.
 * Core defines each tool's schema beside its owner; the renderer only needs the names.
 */
export const INSPECT_DESIGN_TOOL_NAME = 'inspect_design';
export const INSPECT_PREVIEW_TOOL_NAME = 'inspect_preview';
export const PROPOSE_PREVIEW_CONFIGURATION_TOOL_NAME = 'propose_preview_configuration';

/** What one result of a tool holds at most: so many pictures, and so many bytes of them together. The MCP server takes a response of this size with its Base64 (`MAX_BRIDGE_RESPONSE_BYTES`). */
export const CLIENT_TOOL_MAX_IMAGES = 5;
export const CLIENT_TOOL_MAX_IMAGES_BYTES = 12 * 1024 * 1024;

/** A call to each of them: while it runs, once it is over, where it failed, and what it is about. */
const CLIENT_TOOL_WORDS: Readonly<Record<string, { doing: string; did: string; failed: string; object: string }>> = {
  [INSPECT_DESIGN_TOOL_NAME]: { doing: 'Checking', did: 'Checked', failed: 'Could not check', object: 'the design' },
  [INSPECT_PREVIEW_TOOL_NAME]: { doing: 'Reading', did: 'Read', failed: 'Could not read', object: 'the preview' },
  [PROPOSE_PREVIEW_CONFIGURATION_TOOL_NAME]: { doing: 'Proposing', did: 'Proposed', failed: 'Could not propose', object: 'a configuration' },
  list_chats: { doing: 'Looking for', did: 'Looked for', failed: 'Could not look for', object: 'other chats' },
  read_chat: { doing: 'Reading', did: 'Read', failed: 'Could not read', object: 'another chat' },
  ask_chat: { doing: 'Asking', did: 'Asked', failed: 'Could not ask', object: 'another chat' },
  write_to_chat: { doing: 'Writing to', did: 'Wrote to', failed: 'Could not write to', object: 'another chat' },
  reply_to_chat: { doing: 'Answering', did: 'Answered', failed: 'Could not answer', object: 'another chat' }
};

const CHAT_NAME_LIMIT = 48;

/** What a call to a Task Monki tool does or did, in the person's words. `chat`: the name of the chat it is about, where that is known. */
export function clientToolWords(tool: string, state: 'active' | 'completed' | 'failed', chat?: string): { label: string; object: string } {
  const words = CLIENT_TOOL_WORDS[tool]!;
  const name = chat && chat.length > CHAT_NAME_LIMIT ? `${chat.slice(0, CHAT_NAME_LIMIT - 1).trimEnd()}…` : chat;
  return {
    label: state === 'active' ? words.doing : state === 'failed' ? words.failed : words.did,
    object: name && words.object === 'another chat' ? `“${name}”` : words.object
  };
}

/** What a call to a Task Monki tool does, in the person's words; undefined for any other tool. */
export function clientToolActivityLabel(tool: string | undefined): string | undefined {
  if (!tool || !(tool in CLIENT_TOOL_WORDS)) return undefined;
  const { label, object } = clientToolWords(tool, 'active');
  return `${label} ${object}`;
}

/**
 * The Task Monki tool a provider's tool identifier names, if any. Providers spell MCP tool
 * names as `mcp__<server>__<tool>`, `<server>__<tool>`, `<server>_<tool>` or the bare name.
 */
export function clientToolNameFromIdentifier(identifier: string | undefined): string | undefined {
  if (!identifier) return undefined;
  return Object.keys(CLIENT_TOOL_WORDS).find(
    (tool) => identifier === tool || identifier.endsWith(`__${tool}`) || identifier.endsWith(`_${tool}`) || identifier.endsWith(`: ${tool}`)
  );
}
