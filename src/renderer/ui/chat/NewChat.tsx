import { useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { isWorkRepository, type AgentExecutionSettings, type Repository } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import { chosenSettings } from '../../model/chat/chatAgents';
import { ActionMenu } from '../ActionMenu';
import { ChatSkeleton } from '../ChatSkeleton';
import { Skeleton } from '../Skeleton';
import type { ChatAgents, ChatHost } from './chatHost';
import { ChatField } from './ChatField';

const PLACEHOLDER = 'Ask a question or describe a change';
const LAST_REPOSITORY = 'task-monki.new-chat.repository';
const DRAFT = 'task-monki.new-chat.draft';
/** What each repository's last chat began with: the next one begins so too. */
const LAST_SETTINGS = 'task-monki.new-chat.settings';

/** One field: the repository, the agent and the words. The agent reads and answers; a task can come of it later. */
export function NewChat({ client, repositories, agents, agentsReading, defaultSettings, onStarted }: {
  client: HostClient;
  /** Undefined until they are read. */
  repositories: readonly Repository[] | undefined;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  defaultSettings: AgentExecutionSettings;
  onStarted(taskId: string): void;
}) {
  const { ops, native } = client;
  const available = (repositories ?? []).filter((repository) => repository.status === 'AVAILABLE' && isWorkRepository(repository));
  const [chosen, setChosen] = useState(() => stored(LAST_REPOSITORY));
  const repository = available.find((candidate) => candidate.id === chosen) ?? available[0];
  const [text, setText] = useState(() => stored(DRAFT) ?? '');
  const [choice, setChoice] = useState<AgentExecutionSettings>();
  const [id] = useState(() => crypto.randomUUID());
  const words = useRef(text);
  words.current = text;
  const [last] = useState(lastSettings);
  const used = repository ? last[repository.id] : undefined;
  const settings = chosenSettings({ ...(choice ?? used ? { choice: choice ?? used } : {}), task: defaultSettings, runtimeId: defaultSettings.runtimeId ?? 'codex' });
  const host = useMemo<ChatHost>(() => ({
    taskId: id,
    ...(agents ? { agents } : {}), agentsReading,
    draft: () => ({ text: words.current }),
    onDraft: (_chat, next) => {
      setText(next);
      keep(DRAFT, next);
    },
    update: async () => undefined,
    removeChat: async () => undefined,
    writing: {
      send: async () => undefined, edit: async () => undefined, hold: async () => undefined, resend: async () => undefined, resume: async () => undefined,
      stop: async () => undefined, startNow: async () => undefined, allow: async () => undefined, answer: async () => undefined,
      files: {
        onStageBatch: ops.stageTaskAttachmentBatch, onDiscard: (draftId) => ops.discardTaskAttachmentDraft({ draftId }), readClipboardImage: native.readClipboardImage,
        readDraft: (attachmentId, draftId) => ops.readTaskAttachment({ attachmentId, ...(draftId ? { draftId } : {}) })
      }
    }
  }), [agents, agentsReading, id, native, ops]);
  if (!repositories) return <><Skeleton /><ChatSkeleton starts placeholder={PLACEHOLDER} /></>;
  if (!repository) return <div className="tm-chat" data-new=""><div className="tm-chat__column"><p className="tm-chat-note">Add a repository in Settings first.</p></div></div>;
  return (
    <div className="tm-chat" data-new="">
      <div className="tm-chat__dock">
        <div className="tm-chat__column">
          <ChatField host={host} chatId={id} label="New chat" placeholder={PLACEHOLDER} settings={settings} onSettings={setChoice}
            working={false} choosesWhen={false} agent="The agent" withAccess={false} autoFocus
            before={available.length > 1 ? (
              <ActionMenu triggerClassName="tm-chat-tool" selection="single" align="start" label={`Repository: ${repository.name}`}
                trigger={<><span className="tm-chat-tool__words">{repository.name}</span><ChevronDown size={13} aria-hidden="true" /></>}
                items={available.map((candidate) => ({ id: candidate.id, label: candidate.name, pressed: candidate.id === repository.id, onSelect: () => {
                  setChosen(candidate.id);
                  keep(LAST_REPOSITORY, candidate.id);
                } }))} />
            ) : <span className="tm-chat-tool tm-chat-tool--still">{repository.name}</span>}
            onSend={async (message) => {
              const { taskId } = await ops.startTalk({
                repositoryId: repository.id, id, text: message.text, settings, ...(message.references.length ? { references: message.references } : {}),
                ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {})
              });
              keep(DRAFT, '');
              const { runtimeId, model, modelProvider, reasoningEffort } = settings;
              keep(LAST_SETTINGS, JSON.stringify({ ...lastSettings(), [repository.id]: { runtimeId, model, modelProvider, reasoningEffort } }));
              onStarted(taskId);
            }}
            onStop={() => undefined} />
        </div>
      </div>
    </div>
  );
}

function lastSettings(): Record<string, AgentExecutionSettings | undefined> {
  try {
    const kept = JSON.parse(stored(LAST_SETTINGS) ?? '{}') as unknown;
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept as Record<string, AgentExecutionSettings> : {};
  } catch {
    return {};
  }
}

function stored(key: string): string | undefined {
  try {
    return window.localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function keep(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // The page keeps the words for as long as it stands.
  }
}
