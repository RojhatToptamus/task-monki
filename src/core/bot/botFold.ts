import { botAnswer, isTurnUnderWay, type Chat } from '../../shared/chat';
import type { Bot } from '../../shared/bot';
import type { RunRecord, TaskSnapshot } from '../../shared/contracts';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';

const OLD_MS = 14 * 24 * 60 * 60_000;
const KEPT_SESSIONS = 40;

type Stores = Pick<ApplicationPersistence, 'database' | 'tasks' | 'agentRuntime' | 'bots'>;

/**
 * Makes old turns of a bot's chat light. What weighs is their steps and not their words: each answer moves to
 * `bot_said`, and its session goes with all records of its turns. The person's messages stay as they are, and each
 * still names the turn that read it, which is how its answer is found.
 */
export async function foldOldTurns(stores: Stores, bot: Pick<Bot, 'id' | 'taskId'>, now = Date.now()): Promise<number> {
  const snapshot = await stores.tasks.snapshot();
  const sessions = foldableSessions(snapshot, bot.taskId, now);
  const messages = snapshot.chatMessages.filter((message) => message.chatId === bot.taskId);
  if (sessions.size === 0) return 0;
  const told = new Set((await stores.bots.list('said', { bot_id: bot.id })).map(({ runId }) => runId));
  for (const [sessionId, runs] of sessions) {
    const answers = runs.map((run) => botAnswer(run, snapshot.runs, messages));
    const lines = await Promise.all(runs.map((run) => stores.bots.turnEntry(bot.id, run.id)));
    const wakes = messages.filter((message) => message.wake && runs.some((run) => run.id === message.runId));
    await stores.tasks.serializePersistenceMutation(() => stores.database.write(async () => {
      for (const [index, run] of runs.entries()) {
        const read = messages.filter((message) => message.runId === run.id);
        // Nobody sees the last words of a turn that the app started, only what it told, which stands in `bot_said` since then.
        if (!answers[index] || read.length === 0 || read.some((message) => message.wake)) continue;
        await stores.bots.save('said', {
          id: run.id, botId: bot.id, runId: run.id, afterOrder: Math.max(...read.map(({ order }) => order)), at: run.endedAt ?? run.startedAt, text: answers[index],
          ...(lines[index] ? { line: lines[index].words } : {})
        });
      }
      await stores.agentRuntime.purgeSessions(new Set([sessionId]));
      await stores.tasks.forgetTurns(bot.taskId, new Set(runs.map(({ id }) => id)), new Set(wakes.filter(({ runId }) => !told.has(runId)).map(({ id }) => id)));
    }));
  }
  return sessions.size;
}

/** The sessions of a chat that ended long ago, that are not among its newest, and that nothing goes on from. */
function foldableSessions(snapshot: TaskSnapshot, taskId: string, now: number): Map<string, RunRecord[]> {
  const bySession = new Map<string, RunRecord[]>();
  for (const run of snapshot.runs) if (run.taskId === taskId) bySession.set(run.sessionId, [...bySession.get(run.sessionId) ?? [], run]);
  const endOf = (runs: readonly RunRecord[]) => runs.map((run) => run.endedAt ?? run.startedAt).sort().at(-1)!;
  const newestFirst = [...bySession].sort(([, left], [, right]) => endOf(right).localeCompare(endOf(left)));
  const used = usedSessions(snapshot, taskId);
  const unsettled = new Set(snapshot.chatMessages.filter(({ state }) => state === 'WAITING' || state === 'HANDED_OVER').map(({ runId }) => runId));
  return new Map(newestFirst.slice(KEPT_SESSIONS).filter(([sessionId, runs]) =>
    !used.has(sessionId) && now - Date.parse(endOf(runs)) > OLD_MS && runs.every((run) => !isTurnUnderWay(run.status) && !unsettled.has(run.id))));
}

function usedSessions(snapshot: TaskSnapshot, taskId: string): Set<string | undefined> {
  const task = snapshot.tasks.find(({ id }) => id === taskId);
  const ofChat = (chat: Chat) => [chat.sessionId, chat.startsFrom?.sessionId, chat.origin?.sessionId, ...(chat.versions ?? []).map(({ sessionId }) => sessionId)];
  return new Set([
    task?.currentAgentSessionId, snapshot.runs.find(({ id }) => id === task?.currentRunId)?.sessionId,
    // A branch in another task can go on from here too.
    ...snapshot.chats.flatMap(ofChat),
    ...snapshot.agentSessions.flatMap(({ parentSessionId, forkedFromSessionId }) => [parentSessionId, forkedFromSessionId])
  ]);
}
