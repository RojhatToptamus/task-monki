import { randomUUID } from 'node:crypto';
import { MAIN_BOT_NAME, type Bot } from '../../shared/bot';
import type { TemplateRecords } from '../../shared/botTemplates';
import type { Repository } from '../../shared/contracts';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';

type Stores = Pick<ApplicationPersistence, 'database' | 'tasks' | 'bots' | 'settings'>;
/** What differs between bots at their start. */
type NewBot = Pick<Bot, 'main' | 'name' | 'character' | 'state' | 'purpose' | 'template' | 'repositoryIds'> & Partial<Pick<Bot, 'starts' | 'openAtMost'>>;

/** A bot's chat, its record and what comes with it (`records`) come together or not at all. It begins without any right. */
export async function addBot(stores: Stores, noProject: () => Promise<Repository>, given: NewBot, records?: Omit<TemplateRecords, 'bot'>): Promise<Bot> {
  const [repository, settings] = [await noProject(), await stores.settings.get()];
  const id = randomUUID();
  return stores.tasks.serializePersistenceMutation(() => stores.database.write(async () => {
    const talk = await stores.tasks.createTask({
      title: given.name, prompt: given.name, repositoryId: repository.id, talk: true, botId: id, agentSettings: { runtimeId: settings.defaultRuntimeId }
    });
    const bot: Bot = {
      id, taskId: talk.id, always: [], access: 'ASK', leaves: 10, starts: 'ANY', openAtMost: 12, reviews: true, tells: 'QUESTIONS_AND_RESULTS',
      seen: { at: talk.createdAt, main: {} }, createdAt: talk.createdAt, updatedAt: talk.createdAt, ...given
    };
    await stores.bots.save('bots', bot);
    const made = { botId: bot.id, createdAt: talk.createdAt, updatedAt: talk.createdAt };
    const source = { kind: 'WRITTEN' as const, at: talk.createdAt };
    for (const promise of records?.promises ?? []) await stores.bots.save('promises', { id: randomUUID(), ...made, ...promise, state: 'OPEN' });
    for (const goal of records?.goals ?? []) {
      await stores.bots.save('goals', { id: randomUUID(), ...made, ...goal, looks: 'CHANGES', then: 'PROPOSE', ends: false, values: [], source, state: 'ACTIVE', refused: 0, results: [] });
    }
    for (const rule of records?.rules ?? []) await stores.bots.save('rules', { id: randomUUID(), ...made, ...rule, backup: [], source, state: 'ACTIVE' });
    return bot;
  }));
}

/** The one bot that everybody has. It is there from the first start and does nothing until the person starts it. Answers with its id where it is new. */
export async function ensureMainBot(stores: Stores, noProject: () => Promise<Repository>): Promise<string | undefined> {
  if ((await stores.bots.bots()).some(({ main }) => main)) return undefined;
  return (await addBot(stores, noProject, { main: true, name: MAIN_BOT_NAME, character: 'main', state: 'NEW' })).id;
}
