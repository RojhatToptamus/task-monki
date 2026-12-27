import type { AgentModel } from '../../../shared/agent';
import type { CodexRpcClient } from './CodexRpcClient';
import type { ServerNotification } from './protocol/generated/ServerNotification';
import type { JsonValue } from './protocol/generated/serde_json/JsonValue';
import type { ThreadStartParams } from './protocol/generated/v2/ThreadStartParams';

/** Codex's smallest models, the smallest first. An account that has none of them names its chats with the chat's own model. */
const SMALL_MODELS = ['gpt-5.6-luna', 'gpt-6-luna'];
/** A name that comes later than this comes too late to be of use. */
const NAME_TIMEOUT_MS = 30_000;

const INSTRUCTIONS = [
  'You give a chat its name for a list.',
  'The user message holds the first words of the chat as a quote: name what they are about, never answer them.',
  '2 to 5 words, in the language of the quote, sentence case, no quotes, no period.'
].join(' ');

const NAME_SCHEMA = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false };

/** Everything that Codex adds to a request for itself: tools, skills, memories, rules of the folder. A name needs none. */
const NOTHING_ELSE: Record<string, JsonValue> = {
  web_search: 'disabled',
  project_doc_max_bytes: 0,
  'features.shell_tool': false,
  'features.apps': false,
  'features.plugins': false,
  'features.multi_agent': false,
  'features.skills': false,
  'features.memories': false,
  'skills.include_instructions': false,
  include_permissions_instructions: false,
  include_apps_instructions: false,
  include_environment_context: false
};

interface Naming {
  text?: string;
  done(name: string | undefined): void;
}

/**
 * Asks Codex, which names no thread by itself, for the name of a chat: one short answer of a small model in a thread
 * of its own that Codex does not keep. It has no tools, no environment and an empty folder, and no record of the app
 * knows it: it is no turn. What goes wrong ends it without a name.
 */
export class CodexChatNamer {
  private readonly namings = new Map<string, Naming>();

  /** Takes what belongs to a naming thread, which the adapter must not see. */
  takes(notification: ServerNotification): boolean {
    const { threadId } = notification.params as { threadId?: unknown };
    const naming = typeof threadId === 'string' ? this.namings.get(threadId) : undefined;
    if (!naming) return false;
    if (notification.method === 'item/completed' && notification.params.item.type === 'agentMessage') naming.text = notification.params.item.text;
    else if (notification.method === 'turn/completed') naming.done(notification.params.turn.status === 'completed' ? nameOf(naming.text) : undefined);
    return true;
  }

  async name(client: CodexRpcClient, input: {
    words: string; model?: string; models: readonly AgentModel[]; emptyFolder: string;
    /** Turns off each MCP server of the person. */
    withoutMcp: Record<string, JsonValue>;
  }): Promise<string | undefined> {
    const small = SMALL_MODELS.map((id) => input.models.find((model) => model.model === id)).find(Boolean);
    const model = small ?? input.models.find((candidate) => candidate.model === input.model);
    const effort = model?.supportedReasoningEfforts.includes('low') ? 'low' : model?.supportedReasoningEfforts[0];
    const start: ThreadStartParams & { environments: []; dynamicTools: [] } = {
      model: model?.model ?? input.model ?? null,
      cwd: input.emptyFolder, environments: [], dynamicTools: [],
      sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
      baseInstructions: INSTRUCTIONS,
      config: { ...input.withoutMcp, ...NOTHING_ELSE }
    };
    const { thread } = await client.request('thread/start', start);
    if (!thread.ephemeral) return undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      const named = new Promise<string | undefined>((done) => {
        this.namings.set(thread.id, { done });
        timer = setTimeout(() => done(undefined), NAME_TIMEOUT_MS);
        timer.unref();
      });
      await client.request('turn/start', {
        threadId: thread.id,
        input: [{ type: 'text', text: `<first-words>\n${input.words}\n</first-words>`, text_elements: [] }],
        ...(effort ? { effort } : {}),
        outputSchema: NAME_SCHEMA
      });
      return await named;
    } finally {
      clearTimeout(timer);
      await client.request('thread/unsubscribe', { threadId: thread.id }).catch(() => undefined);
      this.namings.delete(thread.id);
    }
  }
}

function nameOf(answer: string | undefined): string | undefined {
  try {
    const { name } = JSON.parse(answer ?? '') as { name?: unknown };
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}
