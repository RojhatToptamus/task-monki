import type { AgentRunMode, AgentSessionRole } from '../../../shared/agent';
import type { AgentRuntimePurpose } from '../../../shared/agentRuntime';
import { CLIENT_TOOL_MAX_IMAGES, CLIENT_TOOL_MAX_IMAGES_BYTES } from '../../../shared/clientTools';

export const CLIENT_TOOL_MAX_TEXT_BYTES = 32 * 1024;
/** Every environment variable the client-tool MCP server receives starts with this; their values are secret. */
export const CLIENT_TOOL_ENV_PREFIX = 'TASK_MONKI_CLIENT_TOOL_';
export const CLIENT_TOOL_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface ClientToolImage {
  mimeType: 'image/png';
  bytes: Buffer;
  width: number;
  height: number;
}

/** One app-owned tool as the provider sees it: a name, a description, and a JSON schema for its input. */
export interface ClientToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What a tool handler returns: bounded text and, for browser tools, a few PNGs, in the order in which the text speaks of them. */
export interface ClientToolResult {
  text: string;
  images?: readonly ClientToolImage[];
}

export type ClientToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: 'image/png' };

/**
 * The app-owned tools one kind of agent session may call. The orchestrator grants the set's
 * tool names to each run of that mode, and the bridge accepts a call only from a run that holds
 * the grant for the exact tool.
 */
export interface ClientToolSet {
  id: 'design' | 'preview' | 'chats' | 'bot';
  /** The product surface the set serves, for messages. */
  label: 'Design' | 'Preview' | 'Chat' | 'Bot';
  modes: readonly AgentRunMode[];
  purposes: readonly AgentRuntimePurpose[];
  sessionRole: AgentSessionRole;
  definitions: readonly ClientToolDefinition[];
  /** The definitions' names: what runs are granted and what the bridge admits. */
  tools: readonly string[];
  /** The MCP server name ACP agents register; provider tool titles derive from it. */
  mcpServerName: string;
}

export function clientToolContent(result: ClientToolResult): ClientToolContent[] {
  if (Buffer.byteLength(result.text, 'utf8') > CLIENT_TOOL_MAX_TEXT_BYTES) {
    throw new Error('The tool text result is too large.');
  }
  const images = result.images ?? [];
  const positive = (size: number) => Number.isSafeInteger(size) && size > 0;
  if (
    images.length > CLIENT_TOOL_MAX_IMAGES || images.reduce((sum, { bytes }) => sum + bytes.byteLength, 0) > CLIENT_TOOL_MAX_IMAGES_BYTES ||
    images.some(({ mimeType, bytes, width, height }) => mimeType !== 'image/png' || bytes.byteLength > CLIENT_TOOL_MAX_IMAGE_BYTES || !positive(width) || !positive(height))
  ) {
    throw new Error('The tool image result is invalid.');
  }
  return [{ type: 'text', text: result.text }, ...images.map(({ bytes, mimeType }) => ({ type: 'image' as const, data: bytes.toString('base64'), mimeType }))];
}

/** Tool failures reach the provider as text; paths and oversized messages never do. */
export function safeClientToolFailure(error: unknown, fallback = 'The tool operation failed.'): string {
  const message = (error instanceof Error ? error.message : String(error)).trim();
  return message.length > 0 && message.length <= 1_000 && !message.includes('/') && !message.includes('\\')
    ? message
    : fallback;
}
