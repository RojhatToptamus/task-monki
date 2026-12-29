import { useEffect, useMemo, useRef, useState } from 'react';
import { isWorkRepository, type AgentExecutionSettings, type Repository } from '../../../shared/contracts';
import { keptBy, type HostClient, type HostFacts } from '../../api/hostClient';
import { ableSettings, agentsThat, chosenSettings } from '../../model/chat/chatAgents';
import { Menu, type MenuItem } from '../../parts/Menu';
import { Thread } from '../../parts/Thread';
import { ChatSkeleton } from '../ChatSkeleton';
import { Skeleton } from '../../parts/Skeleton';
import type { ChatAgents, ChatHost } from './chatHost';
import { Presence } from '../../parts/presence';
import { NewProjectDialog, type ProjectMaker } from '../NewProjectDialog';
import { NO_PROJECT } from '../../model/chat/chatList';
import { ChatField } from './ChatField';
import { chatPlaceKey, chatReferences } from './chatHostBinding';
import { useLeaving, useWritingDesk } from './writing';

const PLACEHOLDER = 'Ask a question or describe a change';
const LAST_REPOSITORY = 'task-monki.new-chat.repository';
const DRAFT = 'task-monki.new-chat.draft';
/** In the place of a repository's id: a chat without a project. */
const NONE = 'none';
/** The chat that has no id yet. */
const NEW = 'new';
/** What each repository's last chat began with: the next one begins so too. */
const LAST_SETTINGS = 'task-monki.new-chat.settings';

/** One field: the project, if there is one, the agent and the words. The agent reads and answers; a task can come of it later. */
export function NewChat({ client, repositories, projects, agents: everyAgent, agentsReading, defaultSettings, onStarted }: {
  client: HostClient;
  /** Undefined until they are read. */
  repositories: readonly Repository[] | undefined;
  projects: ProjectMaker;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  defaultSettings: AgentExecutionSettings & { runtimeId: string };
  onStarted(taskId: string): void;
}) {
  const { ops, native, facts } = client;
  const lastRepository = keptBy(LAST_REPOSITORY, facts);
  const draft = keptBy(DRAFT, facts);
  const available = (repositories ?? []).filter((repository) => repository.status === 'AVAILABLE' && isWorkRepository(repository));
  const [chosen, setChosen] = useState(() => stored(lastRepository));
  // Without a word of the person a chat has the code that they used last: none begins without it by accident.
  const repository = chosen === NONE ? undefined : available.find((candidate) => candidate.id === chosen) ?? available[0];
  const key = repository?.id ?? NONE;
  const [making, setMaking] = useState<string>();
  const [choice, setChoice] = useState<AgentExecutionSettings>();
  const desk = useWritingDesk();
  const place = desk.place(DRAFT).follow({ text: stored(draft) ?? '', keep: ({ text }) => keep(draft, text) });
  const starts = useLeaving(place).sending.length > 0;
  /** The person still looks at the new chat: a late start takes nobody out of another one. */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const [last] = useState(lastSettings);
  const used = last[key];
  // Until it is a task, a chat only reads.
  const agents = useMemo(() => everyAgent && agentsThat(everyAgent, 'READING_CHAT'), [everyAgent]);
  const own = chosenSettings({ ...(choice ?? used ? { choice: choice ?? used } : {}), task: defaultSettings, runtimeId: defaultSettings.runtimeId });
  const settings = everyAgent && agents ? ableSettings(everyAgent, agents, own) : own;
  const host = useMemo<ChatHost>(() => ({
    taskId: NEW, place: () => desk.place(DRAFT),
    ...(agents ? { agents } : {}), agentsReading,
    update: async () => undefined,
    removeChat: async () => undefined,
    writing: {
      send: async () => undefined, edit: async () => undefined, hold: async () => undefined, resend: async () => undefined, resume: async () => undefined,
      stop: async () => undefined, startNow: async () => undefined, allow: async () => undefined, answer: async () => undefined,
      files: {
        onStageBatch: ops.stageTaskAttachmentBatch, onDiscard: (draftId) => ops.discardTaskAttachmentDraft({ draftId }), readClipboardImage: native.readClipboardImage,
        readDraft: (attachmentId, draftId) => ops.readTaskAttachment({ attachmentId, draftId })
      }
    }
  }), [agents, agentsReading, desk, native, ops]);
  if (!repositories) return <><Skeleton /><ChatSkeleton starts placeholder={PLACEHOLDER} /></>;
  const choose = (id: string) => {
    setChosen(id);
    if (id !== NONE) rememberChatProject(id, facts);
  };
  const none: MenuItem = { id: NONE, label: NO_PROJECT, pressed: !repository, onSelect: () => choose(NONE) };
  const named = available.map((candidate): MenuItem => ({ id: candidate.id, label: candidate.name, pressed: candidate.id === repository?.id, onSelect: () => choose(candidate.id) }));
  const name = repository?.name ?? NO_PROJECT;
  return <>
    <Thread starts foot={<ChatField starts host={host} chatId={NEW} place={place} {...(starts ? { away: 'The chat starts' } : {})} about={JSON.stringify([key, settings])} label="New chat" placeholder={PLACEHOLDER} settings={settings} onSettings={setChoice}
      working={false} choosesWhen={false} agent="The agent" withAccess={false} autoFocus
      before={
        <Menu look="chip" selection="single" align="start" label={`Project: ${name}`} trigger={name} items={[
          ...named, { ...none, separated: named.length > 0 },
          { id: 'new', label: 'New project…', separated: true, onSelect: () => void projects.place().then(setMaking, () => setMaking('~/code')) }
        ]} />
      }
      onSend={async (message) => {
        const { taskId } = await ops.startTalk({
          ...(repository ? { repositoryId: repository.id } : {}), id: message.id, text: message.text, settings, ...(message.references.length ? { references: chatReferences(message.references) } : {}),
          ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {})
        });
        const { runtimeId, model, modelProvider, reasoningEffort } = settings;
        keep(LAST_SETTINGS, JSON.stringify({ ...lastSettings(), [key]: { runtimeId, model, modelProvider, reasoningEffort } }));
        if (!here.current) return;
        // What was written since goes on in the chat that shows now.
        place.moveTo(desk.place(chatPlaceKey(client.facts.hostId, taskId)));
        onStarted(taskId);
      }}
      onStop={() => undefined} />} />
    <Presence>{making !== undefined ? (
      <NewProjectDialog maker={projects} place={making} onClose={() => setMaking(undefined)} onMade={(project) => {
        setMaking(undefined);
        choose(project.id);
      }} />
    ) : null}</Presence>
  </>;
}

/** The project that the next new chat begins with. */
export function rememberChatProject(id: string, facts: Pick<HostFacts, 'name' | 'server'>): void {
  keep(keptBy(LAST_REPOSITORY, facts), id);
}

/** The projects with the one that the last chat was about first. */
export function lastProjectFirst<T extends { id: string }>(projects: readonly T[], facts: Pick<HostFacts, 'name' | 'server'>): readonly T[] {
  const last = stored(keptBy(LAST_REPOSITORY, facts));
  return [...projects].sort((left, right) => Number(right.id === last) - Number(left.id === last));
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
