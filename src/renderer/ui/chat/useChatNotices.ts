import { useEffect, useRef } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import { ledTasks } from '../../model/bot/botList';
import type { HostClient } from '../../api/hostClient';
import { chatNotices, type ChatNotice } from '../../model/chat/chatList';
import type { BotPage } from '../../../shared/bot';
import { factsAt, plainReferences } from '../../../shared/botReferences';
import { answerFacts } from '../../model/bot/botNames';
import { botNotices, firstSentence, type BotDesk } from '../../model/bot/botInbox';
import { useBotDesk } from '../bot/useBots';
import { useChatList } from './useChatList';

/**
 * A word of the system when a chat needs the person or finished while they looked elsewhere: at
 * another chat, or away from the app. Never for the chat on the screen. An agent that works for a bot says nothing of its own:
 * the bot tells what counts, under its name.
 */
export function useChatNotices({ client, enabled, watching, onOpen }: {
  client: HostClient;
  enabled: boolean;
  /** The chat on the screen. */
  watching(): string | undefined;
  onOpen(taskId: string): void;
}): void {
  const { value: entries } = useChatList(enabled ? client : undefined);
  const { value: desk } = useBotDesk(enabled ? client : undefined);
  const before = useRef<readonly ChatListEntry[] | undefined>(undefined);
  const deskBefore = useRef<BotDesk | undefined>(undefined);
  const latest = useRef({ watching, onOpen, desk });
  latest.current = { watching, onOpen, desk };
  useEffect(() => {
    const known = before.current;
    before.current = entries;
    if (!known || !entries) return;
    const { bots = [] } = latest.current.desk ?? {};
    const led = new Set([...bots.map(({ taskId }) => taskId), ...ledTasks(bots)]);
    say(chatNotices(known, entries.filter(({ taskId }) => !led.has(taskId)), seen));
  }, [entries]);
  useEffect(() => {
    const known = deskBefore.current;
    deskBefore.current = desk;
    if (!known || !desk) return;
    for (const { newsOf, ...notice } of botNotices(known, desk, seen)) {
      const page = desk.pages.find(({ bot }) => bot.id === newsOf);
      if (page && client) void newsOfBot(client, page, before.current ?? []).then((body) => { if (body) say([{ ...notice, body }]); }, () => undefined);
      else say([notice]);
    }
  }, [desk]);

  function seen(taskId: string): boolean {
    return document.hasFocus() && latest.current.watching() === taskId;
  }
  function say(notices: readonly ChatNotice[]): void {
    if (typeof Notification === 'undefined' || Notification.permission === 'denied') return;
    for (const { taskId, title, body } of notices) {
      // One for each chat at a time: a newer word takes the older one's place.
      const shown = new Notification(title, { body, tag: taskId });
      shown.onclick = () => {
        window.focus();
        latest.current.onOpen(taskId);
      };
    }
  }
}

/** The first sentence of what a bot said last: by itself, or as the answer of its last turn. */
async function newsOfBot({ ops }: HostClient, { bot, work, refs }: BotPage, tasks: readonly ChatListEntry[]): Promise<string | undefined> {
  const [said, talk] = await Promise.all([ops.listBotSaid({ botId: bot.id }), ops.getTaskDetail({ taskId: bot.taskId })]);
  const runs = talk.kind === 'FULL' ? talk.detail.runs.filter((run) => run.chatId === bot.taskId && run.endedAt && run.finalMessage) : [];
  const last = [...said.map(({ at, text }) => ({ at, text })), ...runs.map((run) => ({ at: run.endedAt!, text: run.finalMessage! }))].sort((left, right) => right.at.localeCompare(left.at))[0];
  return last && firstSentence(plainReferences(last.text, factsAt(answerFacts({ bot, work, refs }, { tasks, projects: [] }), last.at)));
}
