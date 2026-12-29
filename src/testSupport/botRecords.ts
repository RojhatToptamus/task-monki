import type { Bot, BotLead, BotPage, BotPermission, BotSummary, BotWork, BotWorkRow, LeadFacts } from '../shared/bot';

export const NOW = '2026-12-28T20:00:00.000Z';
/** A time so many minutes before or after `NOW`. */
export const minutes = (count: number): string => new Date(Date.parse(NOW) + count * 60_000).toISOString();

export function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1', main: true, taskId: 'talk-1', name: 'Monki', character: 'main', state: 'ON', always: [], access: 'ASK', leaves: 10, starts: 'ANY',
    openAtMost: 12, reviews: true, tells: 'QUESTIONS_AND_RESULTS', seen: { at: NOW, main: {} }, createdAt: NOW, updatedAt: NOW, ...overrides
  };
}

export function makeLead(overrides: Partial<BotLead> = {}): BotLead {
  return {
    taskId: 'task-1', botId: 'bot-1', state: 'LEADS', brief: 'Export the orders as CSV.', noteIds: [], kind: 'Logic',
    use: { agent: 'codex', access: 'ASK', by: 'DEFAULT', why: 'Your default', since: NOW }, before: [], startMessageId: 'message-1', told: 0, repairs: 0,
    looks: [], createdAt: NOW, updatedAt: NOW, ...overrides
  };
}

export function makePermission(overrides: Partial<BotPermission> = {}): BotPermission {
  return { id: 'permission-1', botId: 'bot-1', acts: ['MERGE'], repositoryIds: ['project-1'], askedAt: NOW, givenAt: NOW, endsAt: minutes(60), state: 'GIVEN', ...overrides };
}

export function makeFacts(overrides: Partial<LeadFacts> = {}): LeadFacts {
  return { asks: [], approvals: [], refused: [], conflicts: [], phase: 'IN_PROGRESS', ...overrides };
}

export function makeRunFacts(overrides: Partial<NonNullable<LeadFacts['run']>> = {}): NonNullable<LeadFacts['run']> {
  return { id: 'run-1', status: 'COMPLETED', files: 3, startedAt: minutes(-30), endedAt: minutes(-20), commandsMs: 0, ...overrides };
}

export function makePullFacts(overrides: Partial<NonNullable<LeadFacts['pull']>> = {}): NonNullable<LeadFacts['pull']> {
  return { number: 41, status: 'OPEN_READY', head: 'head-1', checks: 'PASSING', failing: [], redBefore: [], threads: 0, pushedAt: minutes(-10), ...overrides };
}

export function makeWorkRow(taskId: string, title: string, overrides: Partial<BotWorkRow> = {}): BotWorkRow {
  return { taskId, title, repositoryId: 'repository-1', use: makeLead().use, stage: 'WORKS', running: true, step: 'Running npm test', since: NOW, ...overrides };
}

/** A bot as the list has it, and as its own page has it, from the same work. */
export function makeBotReading({ work, page = {}, ...summary }: Partial<Omit<BotSummary, 'work'>> & { work?: Partial<BotWork>; page?: Partial<BotPage> } = {}): { summary: BotSummary; page: BotPage } {
  const all: BotWork = { needs: [], now: [], next: [], today: [], asked: [], ...work };
  const bot = page.bot ?? makeBot({ id: summary.id ?? 'bot-1', name: summary.name ?? 'Monki', taskId: summary.taskId ?? 'talk-1' });
  const presence = summary.presence ?? 'here';
  return {
    summary: { id: bot.id, taskId: bot.taskId, name: bot.name, character: bot.character, main: bot.main, state: bot.state, presence, unread: false, needs: all.needs.length, ...summary, work: all },
    page: { bot, presence, work: all, questions: [], goals: [], promises: [], rules: [], answers: [], refs: [], ...page }
  };
}
