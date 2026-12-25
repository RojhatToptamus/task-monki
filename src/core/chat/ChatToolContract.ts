import { CHAT_EXCHANGE_LIMIT } from '../../shared/chat';
import type { ClientToolDefinition } from '../agent/clientTools/ClientToolContract';

/** How an agent finds, reads, asks and writes to the other chats of its repository. */
export const CHAT_TOOL_DEFINITIONS = [
  {
    name: 'list_chats',
    description: 'List the other chats of this repository in Task Monki: name, id, state, branch and changed files. Use it to find work that touches yours.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} }
  },
  {
    name: 'read_chat',
    description: 'Read another chat of this repository: the person\'s messages and the agent\'s answers, newest page first, with what Git shows of its files. It disturbs nobody.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['chat'],
      properties: {
        chat: { type: 'string', maxLength: 64, description: 'The id of the chat, from list_chats or from a message.' },
        before: { type: 'integer', minimum: 1, description: 'Reads the page before this entry, as an earlier page named it.' }
      }
    }
  },
  {
    name: 'ask_chat',
    description: `Ask a copy of another chat one question and wait for its answer. The copy knows what that chat knows. The chat itself goes on undisturbed. At most ${CHAT_EXCHANGE_LIMIT} questions and messages between chats for each message of the person.`,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['chat', 'question'],
      properties: {
        chat: { type: 'string', maxLength: 64 },
        question: { type: 'string', minLength: 1, maxLength: 8_000, description: 'One question that can be understood without this chat.' }
      }
    }
  },
  {
    name: 'write_to_chat',
    description: 'Write a message into another chat, which can change its course. The person has to allow it first, unless they named that chat in the message you work on. It arrives when the agent there is done with its turn.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['chat', 'message'],
      properties: { chat: { type: 'string', maxLength: 64 }, message: { type: 'string', minLength: 1, maxLength: 16_000 } }
    }
  },
  {
    name: 'reply_to_chat',
    description: 'Answer the message of another chat\'s agent that started this turn. Once for each message.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['message'],
      properties: { message: { type: 'string', minLength: 1, maxLength: 16_000 } }
    }
  }
] as const satisfies readonly ClientToolDefinition[];

export type ChatToolName = (typeof CHAT_TOOL_DEFINITIONS)[number]['name'];
