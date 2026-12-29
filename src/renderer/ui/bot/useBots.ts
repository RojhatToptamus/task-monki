import type { BotLeadStory, BotLogEntry, BotNote, BotPage, BotSaid, BotSummary, BotUpdate } from '../../../shared/bot';
import type { AgentFacts } from '../../../shared/botAgents';
import type { AppUpdateEvent } from '../../../shared/contracts';
import type { BotDesk } from '../../model/bot/botInbox';
import { hostReading } from '../hostReading';

const CHANGES = new Set<AppUpdateEvent['type']>([
  'bot.updated', 'chat.updated', 'run.started', 'run.state.updated', 'run.terminal', 'interaction.updated', 'github.updated', 'git.updated', 'finding.updated', 'task.updated', 'task.deleted'
]);
/** A new state shows at once. The step of a working agent changes at most so often, so a row can be read. */
const STATE_MS = 50;
const STEP_MS = 2_000;

const after = (event: AppUpdateEvent) => (CHANGES.has(event.type) ? STATE_MS : event.type === 'run.activity' ? STEP_MS : undefined);

/** The bots of This computer with their work. None where the host has none. */
export const useBots = hostReading<BotSummary[]>({
  read: async (client) => (await client.ops.listBots()) ?? [],
  after, failed: 'The bots could not be read.'
});

export interface BotReading { page: BotPage; log: BotLogEntry[]; said: BotSaid[] }

/** One bot with all that its own page shows, the newest rows of what happened, and the newest words that no turn holds. */
export const useBotPage = hostReading<BotReading | undefined>({
  read: async ({ ops }, botId) => {
    const [page, log, said] = await Promise.all([ops.getBot({ botId }), ops.getBotLog({ botId }), ops.listBotSaid({ botId })]);
    return page && { page, log, said };
  },
  after, failed: 'The bot could not be read.'
});

/** Who leads a task, and its life. Nothing for a task without a bot. */
export const useBotLead = hostReading<BotLeadStory | undefined>({
  read: async ({ ops }, taskId) => ops.getBotLead({ taskId }),
  after: (event) => (event.type === 'run.activity' ? undefined : after(event)), failed: 'Who leads this task could not be read.'
});

/** What the bots know, for as long as somebody looks at it. */
export const useBotNotes = hostReading<BotNote[]>({
  read: ({ ops }) => ops.listBotNotes({}),
  after: ({ type, payload }) => (type === 'bot.updated' && (payload as BotUpdate | null)?.what === 'NOTE' ? STATE_MS : undefined), failed: 'The notes could not be read.'
});

/** The agents with what is left of their limits. */
export const useBotAgents = hostReading<AgentFacts[]>({
  read: ({ ops }) => ops.readBotAgents(),
  after: ({ type }) => (type === 'runtime.updated' || type === 'connection.updated' || type === 'run.terminal' ? STATE_MS : undefined), failed: 'The agents could not be read.'
});

/** How much of all tokens a bot used this week, read once as its settings open. */
export const useBotUsage = hostReading<{ percent?: number }>({ read: ({ ops }, botId) => ops.readBotUsage({ botId }), after: () => undefined, failed: 'The usage could not be read.' });

/** All notes that ever were, for a brief that went out with some of them. */
export const useAllBotNotes = hostReading<BotNote[]>({
  read: async ({ ops }) => (await Promise.all([ops.listBotNotes({}), ops.listBotNotes({ forgotten: true })])).flat(), after: () => undefined, failed: 'The notes could not be read.'
});

/** The bots that are on, with their pages, for the parts of the app beside their chats. What an agent does at the moment is not in it. */
export const useBotDesk = hostReading<BotDesk>({
  read: async ({ ops }) => {
    const bots = (await ops.listBots()) ?? [];
    const pages = await Promise.all(bots.filter(({ state }) => state === 'ON').map(({ id }) => ops.getBot({ botId: id })));
    return { bots, pages: pages.filter((page) => page !== undefined) };
  },
  after: (event) => (event.type === 'run.activity' ? undefined : after(event)), failed: 'The bots could not be read.'
});
