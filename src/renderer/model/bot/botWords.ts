import { agentOf, whoWorks } from '../../../shared/agentWords';
import type { BotSummary, BotWorkRow } from '../../../shared/bot';
import { runningOf, stoppedOf } from '../../../shared/botWork';
import { comingTime } from '../formatting';
import { formatClock } from './botTime';

/** What a led task does now, in one line. `restsUntil`: the bot's own row says this time already. */
export function stageWords(row: BotWorkRow, { bot, now, restsUntil, host = 'the Git host' }: { bot: string; now: number; restsUntil?: string | undefined; host?: string | undefined }): string {
  const who = whoWorks(row.works ?? row.use);
  const agent = agentOf(row.use.agent);
  if (row.answers && row.answers.of > 1 && (row.stage === 'WORKS' || row.stage === 'DONE')) {
    const got = row.answers.of - row.answers.open.length;
    return got ? `${got} of ${row.answers.of} answered` : `Asked ${row.answers.of} agents`;
  }
  switch (row.stage) {
    case 'MERGED': return 'Merged';
    case 'DONE': return 'Done';
    case 'WAITS_FOR_TASK': return row.after ? `After ${row.after.title}` : 'Planned';
    case 'ASKS': return `${who}, asking ${bot}`;
    case 'NEEDS_APPROVAL': return row.asks ? `Run ${row.asks.split('\n')[0]}?` : 'Needs your approval';
    case 'PERSON_WORKS': return 'You’re on it';
    case 'REVIEWS': return `${row.reviewer ? whoWorks(row.reviewer) : who}, reviewing`;
    case 'STUCK': return `${who}, ${row.quietSince ? `quiet since ${formatClock(row.quietSince)}` : 'stuck'}`;
    // Between two turns the app itself does the next step.
    case 'WORKS': return row.works && who !== whoWorks(row.use) ? `${who}, then ${whoWorks(row.use)}` : row.idle ? 'Nothing running' : row.running || !row.step || row.step === 'Starting' ? `${who}, ${lower(row.step ?? 'Starting')}` : row.step;
    case 'LIMIT': return !row.until || (restsUntil && comingTime(row.until, now) === comingTime(restsUntil, now)) ? `Waits for ${agent}` : `${agent} is back at ${comingTime(row.until, now)}`;
    case 'OUT': return `${agent} is signed out`;
    case 'FAILED': return 'Failed';
    case 'STOPPED': return 'Stopped';
    case 'CHECKS_FAILED': return 'Checks failed';
    case 'CHECKS_RUN': return 'Checks running';
    case 'SENT_BACK': return 'Needs changes';
    case 'HELD': return row.held ?? `Held on ${host}`;
    case 'CAN_MERGE': return row.collides ? `Conflicts with ${row.collides}` : row.unseen ? 'Look at the page' : 'Ready to merge';
    case 'READY': return 'Ready';
  }
}

/** What only the page knows of whether a bot can speak: the network, and the agents that are connected. */
export interface Reach { online: boolean; voice: boolean }

/** How a bot is, on its own row. `strong`: it needs the person. `until`: it rests until then. */
export function botWords(bot: BotSummary, { online, voice }: Reach, open: boolean, now: number): { words: string; strong?: true; until?: string } {
  if (bot.damaged) return { words: 'Can’t be read' };
  if (bot.state === 'NEW') return { words: voice ? 'New here' : 'Needs an agent' };
  const needs = bot.work.needs.length;
  const running = runningOf(bot.work);
  const working = running ? `${running} working` : undefined;
  const asks = needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : bot.presence === 'asks' ? 'Has a question' : undefined;
  if (asks) return { words: [asks, working].filter(Boolean).join(', '), strong: true };
  if (bot.doing && !open) return { words: bot.doing };
  if (working) return { words: working };
  // Its page says what it does.
  if (bot.doing) return { words: 'Working' };
  if (bot.state === 'OFF') return { words: 'Off' };
  if (!online) return { words: 'Offline' };
  if (bot.presence === 'off') return { words: 'Signed out' };
  if (bot.presence === 'resting') {
    const until = bot.work.now.flatMap((row) => (row.stage === 'LIMIT' && row.until ? [row.until] : [])).sort()[0];
    return until ? { words: `Resting until ${comingTime(until, now)}`, until } : { words: 'Resting' };
  }
  const goesOn = bot.work.now.filter(({ idle }) => !idle).length;
  const stopped = stoppedOf(bot.work).length;
  return { words: goesOn ? `${goesOn} in progress` : stopped ? `${stopped} stopped` : 'Nothing running' };
}

export function lower(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1);
}
