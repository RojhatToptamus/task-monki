import { useCallback, useMemo, useState } from 'react';
import type { AgentChoice, AgentUse, BotSummary, BotWorkRow } from '../../../shared/bot';
import { whoWorks } from '../../../shared/agentWords';
import type { HostClient } from '../../api/hostClient';
import { botSections, ledTasks, type AskedTask } from '../../model/bot/botList';
import { effortWords, findModel, modelGroups, modelLabel, takesWork } from '../../model/chat/chatAgents';
import type { MenuItem } from '../../parts/Menu';
import { pieces } from '../../parts/piece';
import type { ChatAgents } from '../chat/chatHost';
import type { ListLead } from '../chat/ChatList';
import type { Leader } from './BotOnTask';
import type { RowModels } from './BotRows';
import { useChatStep } from '../chat/useChatStep';
import { useOnline } from './BotChat';
import { hasVoice } from './BotChatCards';
import { useBots } from './useBots';
import { useMinute } from './useMinute';

const NO_BOTS: readonly BotSummary[] = [];

/** The bots over the person's chats: their rows, what a press on one does, and which question stands on the page now. */
export function useBotList(client: HostClient, { agents, agentsReading, open, onOpen, onOpenTask, onChanged }: {
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  open: string | undefined;
  onOpen(taskId: string): void;
  onOpenTask(taskId: string): void;
  onChanged(): void | Promise<void>;
}) {
  const { value, error } = useBots(client);
  // Without an answer the list of the chats still shows.
  const list = value ?? (error ? NO_BOTS : undefined);
  const act = useChatStep();
  const online = useOnline();
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<AskedTask>();
  const [focusToken, setFocusToken] = useState(0);
  const [reading, setReading] = useState<string>();
  const now = useMinute();
  const voice = agentsReading || !agents || hasVoice(agents);
  const bots = useMemo(() => list?.filter(({ state }) => state !== 'OFF') ?? NO_BOTS, [list]);
  const sections = useMemo(() => botSections(bots, { open, asked, shown, folded, reach: { online, voice }, now }), [bots, open, asked, shown, folded, online, voice, now]);
  // What a bot asked stays no work of the person, also after it was turned off.
  const led = useMemo(() => new Set([...ledTasks(bots), ...(list ?? NO_BOTS).flatMap(({ work }) => work.asked)]), [bots, list]);
  const talks = useMemo(() => new Set((list ?? NO_BOTS).map(({ taskId }) => taskId)), [list]);
  const { ops } = client;

  /** A row whose question is the bot's leads to it: to the chat where it stands, with the field ready for other words, or there to its answer. */
  const opens = (taskId: string): boolean => {
    const bot = bots.find(({ work }) => work.needs.some((row) => row.taskId === taskId && row.asks !== undefined && row.stage !== 'NEEDS_APPROVAL'));
    if (!bot) return false;
    if (open === bot.taskId && asked?.taskId === taskId) {
      document.querySelector<HTMLElement>(`${pieces('request')} :is([data-look="main"], ul button)`)?.focus();
      return true;
    }
    onOpen(bot.taskId);
    setFocusToken((count) => count + 1);
    return true;
  };
  const leaderOf = (taskId: string): Leader | undefined => {
    for (const bot of bots) {
      const { needs, now: runs, next, today } = bot.work;
      const row = [...needs, ...runs, ...next, ...today].find((one) => one.taskId === taskId);
      if (row) return { bot, agent: row.use.agent, leads: !today.includes(row) };
    }
    return undefined;
  };
  const change = (work: Promise<unknown>, failed: string) => act(work.then(() => onChanged()), failed);
  const goOn = (bot: BotSummary, taskIds?: string[]) => change(ops.continueStopped({ botId: bot.id, ...(taskIds ? { taskIds } : {}) }), taskIds ? 'It does not go on.' : 'They do not go on.');
  const read = (runtimeId: string) => {
    if (!agents?.discover || reading !== undefined) return;
    setReading(runtimeId);
    act(agents.discover(runtimeId).finally(() => setReading(undefined)), 'Its models could not be read.');
  };
  const items = (bot: BotSummary, row: BotWorkRow, models: RowModels): { items: MenuItem[]; note: string } => (row.answers ? {
    items: row.answers.running ? [{ id: 'stop', label: 'Stop', onSelect: () => change(Promise.all(row.answers!.open.map((taskId) => ops.stopChat({ taskId, chatId: taskId }))), 'The agents could not be stopped.') }] : [],
    note: ''
  } : {
    items: [
      ...(models.agents ? [{ id: 'agent', label: 'Agent and model', items: modelItems(models.agents, models.reading, row, read, (use) => change(ops.chooseTaskAgent({ taskId: row.taskId, use }), 'The agent was not changed.')) }] : []),
      ...(row.running ? [{ id: 'stop', label: 'Stop', separated: true, onSelect: () => change(ops.stopChat({ taskId: row.taskId, chatId: row.taskId }), 'The agent could not be stopped.') }] : []),
      ...(row.stage === 'STOPPED' ? [{ id: 'on', label: 'Continue', separated: true, onSelect: () => goOn(bot, [row.taskId]) }] : []),
      { id: 'take', label: 'Take over', separated: !row.running && row.stage !== 'STOPPED', onSelect: () => change(ops.leadTask({ taskId: row.taskId }), 'The task was not taken over.') },
      { id: 'open', label: 'Open task', onSelect: () => onOpenTask(row.taskId) }
    ],
    note: `${whyWords(bot.name, row.use)}${row.works ? ', from its next turn on' : ''}`
  });
  const models = useMemo<RowModels>(() => ({ agents, reading }), [agents, reading]);
  const lead: ListLead | undefined = bots.length ? {
    sections, led, shown, now, models, asked: asked?.taskId,
    events: {
      open: (taskId) => { if (!opens(taskId)) onOpen(taskId); },
      turn: (what, key) => (what === 'shown' ? setShown : setFolded)((known) => (known.has(key) ? new Set([...known].filter((other) => other !== key)) : new Set([...known, key]))),
      opened: ({ use }) => { if (agents && modelGroups(agents).some((group) => group.runtimeId === use.agent && group.unread)) read(use.agent); },
      goOn: (bot) => goOn(bot), items
    }
  } : undefined;
  const main = bots.find((bot) => bot.main)?.taskId;
  return { read: list !== undefined, all: list ?? NO_BOTS, bots, main, lead, talks, opens, leaderOf, focusToken, toField: useCallback(() => setFocusToken((count) => count + 1), []), onAsked: useCallback((taskId: string | undefined, answered: boolean) => setAsked(taskId ? { taskId, answered } : undefined), []) };
}

/** Who works on it, and who or what decided that. */
export function whyWords(bot: string, use: AgentUse): string {
  const who = whoWorks(use);
  if (use.by === 'PERSON' || use.by === 'WORDS') return `You picked ${who}`;
  return `${use.by === 'BOT' ? `${bot} picked ${who}` : who}. ${use.why}`;
}

/** The first models of each agent that can take work, and the efforts of the one that is chosen. An agent that names its models only when asked is asked here. */
function modelItems(agents: ChatAgents, reading: string | undefined, { use }: BotWorkRow, onRead: (runtimeId: string) => void, onChoose: (use: AgentChoice) => void): MenuItem[] {
  const chosen = findModel(agents, { runtimeId: use.agent, ...(use.model ? { model: use.model } : {}) });
  const models = modelGroups(agents).filter((group) => takesWork(agents, group.runtimeId)).flatMap((group): MenuItem[] => [...group.models.slice(0, 3).map((model, index): MenuItem => ({
    id: `${model.runtimeId}/${model.model}`, label: modelLabel(model).label, separated: index === 0, pressed: chosen === model,
    onSelect: () => onChoose({ agent: model.runtimeId, model: model.model, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}) })
  })), ...(group.unread && agents.discover ? [{
    id: `read:${group.runtimeId}`, label: `${reading === group.runtimeId ? 'Reading' : 'Show'} the models of ${group.name}`, separated: !group.models.length, keepsOpen: true, onSelect: () => onRead(group.runtimeId)
  }] : [])]);
  const efforts = chosen?.supportedReasoningEfforts ?? [];
  const now = use.effort ?? chosen?.defaultReasoningEffort;
  return [...models, ...(chosen && efforts.length ? [{
    id: 'effort', label: `Effort: ${effortWords(now) ?? 'its own'}`, separated: true, items: efforts.map((effort): MenuItem => ({
      id: effort, label: effortWords(effort) ?? effort, pressed: effort === now, onSelect: () => onChoose({ agent: use.agent, model: chosen.model, effort })
    }))
  }] : [])];
}
