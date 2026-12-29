import type { AgentUserInputRequest } from '../../shared/agent';
import { whoWorks } from '../../shared/agentWords';
import { effectiveReviewFindings, isBlockingFinding } from '../../shared/agentReviewFindings';
import { checksFailed } from '../../shared/botLead';
import { isDocument, touchesInterface } from '../../shared/botGate';
import type { LeadNotice } from '../../shared/botNotices';
import type { RunRecord, TaskSnapshot } from '../../shared/contracts';
import { workingStepOf } from '../../shared/overviewRunActivity';
import { turnFailure } from '../../shared/turnFailure';
import { agentNameOf } from '../chat/chatPrompts';
import { oneLine, when } from './botPrompts';
import type { LedTask } from './leadFacts';
import type { ShortNames } from './ShortNames';

/** Lines of the code beside one finding. A model that did not see them passed a wrong finding on each time. */
const FINDING_LINES = 12;
const LAST_WORDS = 1_000;

export interface NewsContext {
  all: TaskSnapshot;
  names: ShortNames;
  time: { now: string; zone: string };
  /** The lines of a file in a task's folder as it is now, or nothing where it cannot be read. */
  readLines(folder: string, path: string): Promise<string[] | undefined>;
  /** The last words of an agent's turn. */
  reply(run: RunRecord): Promise<string>;
}

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
const listed = (names: readonly string[]) => names.map((name) => oneLine(name, 200)).join(', ');

/** How the bot reads a task in its news: `t4 "Export orders as CSV", storefront: `. */
export async function aboutTask(taskId: string, { all, names }: NewsContext): Promise<string> {
  const task = all.tasks.find(({ id }) => id === taskId);
  const project = all.repositories.find(({ id }) => id === task?.repositoryId);
  return `${await names.name('t', taskId)} "${oneLine(task?.title ?? 'A task that is gone', 100)}"${project && !project.noProject ? `, ${oneLine(project.name, 80)}` : ''}: `;
}

/** The news of one task, each as the sentence that its bot reads. Every word that somebody else wrote is quoted. */
export async function noticeLine(notice: LeadNotice, led: LedTask, context: NewsContext): Promise<string> {
  return `${await aboutTask(led.lead.taskId, context)}${await sentence(notice, led, context)}`;
}

/** What the app did where an agent was out, since the bot heard of the task last: only a turn of its own tells the person why somebody else works there. */
export function tookOver({ use, before }: Pick<LedTask['lead'], 'use' | 'before'>, since: string | undefined): string | undefined {
  const last = before.at(-1);
  if (!last || last.agent === use.agent || !['RULE', 'BACKUP', 'DEFAULT'].includes(use.by) || (since && use.since <= since)) return undefined;
  return `${whoWorks(use)} works on it now, not ${whoWorks(last)}: ${use.why}.`;
}

async function sentence({ kind, about }: LeadNotice, led: LedTask, context: NewsContext): Promise<string> {
  const { facts, records, change, lead } = led;
  const { all, names, time } = context;
  const { run, pull } = records;
  const agent = agentNameOf(run?.runtimeId ?? lead.use.agent);
  const lastWords = async () => {
    const words = run ? await context.reply(run) : '';
    return words ? `Its last words, quoted: "${oneLine(words, LAST_WORDS)}"` : 'It said nothing.';
  };
  const files = change ? counted(change.files.length, 'file') : 'An unknown number of files';
  const read = `Read the change.${change && touchesInterface(change.files) ? ' It touches the interface: look at its pages.' : ''}`;
  const reviewer = agentNameOf(all.runs.find(({ id }) => id === facts.review?.runId)?.runtimeId ?? '');
  const at = (iso: string) => when(iso, time);

  switch (kind) {
    case 'NO_CHANGE': {
      // It was sent back for this check, and says nothing of it here.
      const red = lead.cause && facts.pull && checksFailed(facts.pull) ? ` The check ${oneLine(lead.cause.check, 80)} is still red${lead.cause.from === 'CHECK_NAME' ? '' : `, quoted: "${oneLine(lead.cause.words, 200)}"`}.` : '';
      const half = records.git?.status === 'CONFLICTED' ? ' Its files still hold both sides of a conflict with its base.' : '';
      return `the turn of ${agent} ended without changing a file.${half || red} ${await lastWords()}`;
    }
    case 'NOT_READ': return `the turn of ${agent} ended, and the app could not read what it changed. ${await lastWords()}`;
    case 'REFUSED': return `these commands were refused, because nobody was there to approve them: ${listed(facts.refused)}. ${await lastWords()}`;
    case 'NO_REVIEW_NEEDED': {
      const why = change?.files.every(({ path }) => isDocument(path)) ? 'documents only' : 'reviews are off';
      return `the turn of ${agent} ended. ${files} changed, and no review is needed: ${why}. ${read}`;
    }
    case 'NO_REVIEWER': return `no connected agent can review this change. ${sentenceOf(lead.unreviewed?.why ?? '')}`.trim();
    case 'REVIEW_PASSED': return `the review of ${reviewer} found nothing. ${files} changed. ${read}`;
    case 'REVIEW_FOUND': return found(led, reviewer, context);
    case 'FAULT': {
      if (about === facts.unsent) return `${agent} could not start twice: ${sentenceOf(records.messages.find(({ id }) => id === about)?.detail ?? 'the app has no reason')}`;
      const failure = run && turnFailure(run);
      if (failure?.cause === 'BLOCKED') return `${agent} did not take the message, because the provider of its model blocked it.${failure.detail ? ` It says, quoted: "${oneLine(failure.detail, 400)}"` : ''} Don't word it another way to get past that, and don't give it to another agent for that. Tell the person.`;
      const why = failure?.detail ? oneLine(failure.detail, 400) : { AGENT_CLOSED: 'its program closed', NO_REPLY: 'it said nothing', APP_CLOSED: 'Task Monki closed' }[failure?.cause as string] ?? 'the app has no reason';
      const kept = facts.change ? ` Kept in its branch: ${counted(change?.files.length ?? 0, 'changed file')}. ${records.pushed ? 'It was pushed.' : 'Nothing was pushed.'}` : '';
      return `${agent} ended ${facts.run?.person ? '' : 'twice '}in the middle of its turn: ${sentenceOf(why)}${kept}`;
    }
    case 'STUCK': {
      const { step, stuck, startedAt } = facts.run!;
      const words = run && workingStepOf(run, all.agentItems, records.worktree?.worktreePath).words;
      const did = words ? `"${oneLine(words, 200)}"` : 'not known';
      if (stuck === 'SAME_STEP') return `${agent} did the same step ${step!.times} times: ${did}.`;
      if (stuck === 'LONG_COMMAND') return `${did} runs since ${at(step!.since)}.`;
      if (stuck === 'LONG_TURN') return `its turn runs since ${at(startedAt)}.`;
      return `no sign of ${agent} since ${at(led.lastSignAt ?? startedAt)}, ${step ? `its last step was ${did}` : 'and it did no step before'}.`;
    }
    case 'IDLE': return `nobody works on it since ${at(facts.run!.endedAt!)}. Go on with it, or tell the person what it waits for.`;
    case 'AGENT_OUT': {
      const until = run && turnFailure(run)?.until;
      return `${agent} is ${facts.halted === 'OUT' ? 'signed out' : until ? `at its limit until ${at(until)}` : 'at its limit, and nobody knows until when'}. The task waits. You can give it to another agent.`;
    }
    case 'NOT_AS_ASKED': {
      const { ranOn } = facts.run!;
      const named = (model: string | undefined, effort: string | undefined) => [model, effort].filter(Boolean).join(', ');
      return `${agent} ran on ${named(ranOn!.model, ranOn!.effort)}, not on ${named(run?.requestedSettings.model, run?.requestedSettings.reasoningEffort)}.`;
    }
    case 'QUESTION': {
      const request = all.interactionRequests.find(({ id }) => id === about);
      const [question] = (request?.request as AgentUserInputRequest | undefined)?.questions ?? [];
      const answers = question?.options?.map(({ label }) => oneLine(label, 200)) ?? [];
      return `${agent} asks, question ${await names.name('q', about!)}: "${oneLine(question?.question ?? 'It did not say what', 1_000)}"${answers.length ? ` Answers: ${answers.join(' / ')}` : ''}`;
    }
    case 'CHECKS': {
      if (!facts.pull!.failing.length) return 'the checks were canceled, or wait for somebody on the Git host.';
      const cause = lead.cause && lead.cause.from !== 'CHECK_NAME' ? ` The log says, quoted: "${oneLine(lead.cause.words, 200)}"` : '';
      return `checks failed a third time: ${listed(facts.pull!.failing)}.${cause}`;
    }
    case 'CHECKS_SLOW': return `the checks run since ${at(facts.pull!.pushedAt!)} without an end.`;
    case 'RED_BEFORE': return `${listed(facts.pull!.failing)} failed, and they were red on ${oneLine(pull?.baseRefName ?? 'main', 80)} before this change. Nothing was sent to its agent.`;
    case 'GREEN': {
      const passed = records.checks?.passingCount ?? 0;
      return `${passed === 1 ? 'its one check is' : `all ${passed} checks are`} green for ${facts.pull!.head.slice(0, 7)}. You did not read this change yet.`;
    }
    case 'PEOPLE': {
      const asked = records.people?.feedback?.reviewers.filter(({ state }) => state === 'CHANGES_REQUESTED').map(({ name }) => name) ?? [];
      return `${asked.length ? listed(asked) : 'somebody'} asked for a change on the pull request. Read it with read_task.`;
    }
    case 'COLLISION': {
      const conflict = records.chat?.conflicts?.find(({ chatId }) => chatId === about);
      return `it changes the same lines as "${oneLine(conflict?.title ?? 'another task', 100)}": ${listed(conflict?.files.slice(0, 20) ?? [])}.`;
    }
    case 'WAITED_FOR_NOTHING': {
      const first = all.tasks.find(({ id }) => id === lead.afterTaskId)?.title;
      return `${first ? `"${oneLine(first, 100)}"` : 'the task before it'} won't be finished. This one waited for it, and does not start by itself.`;
    }
  }
}

async function found({ records }: LedTask, reviewer: string, { readLines }: NewsContext): Promise<string> {
  const gate = records.task?.projection.agentReview;
  const open = effectiveReviewFindings(gate?.result, gate?.findingDecisions ?? []).filter((finding) => finding.state === 'OPEN' && isBlockingFinding(finding));
  const lines = [`the review of ${reviewer} found ${counted(open.length, 'thing')}. The app put the lines beside each. A review can be wrong.`];
  for (const { severity, title, path, line, endLine } of open) {
    const code = path && line && records.worktree ? await readLines(records.worktree.worktreePath, path) : undefined;
    const shown = code?.slice(line! - 1, Math.min(endLine ?? line!, line! + FINDING_LINES - 1)).map((text) => oneLine(text, 400)).join('\n');
    lines.push(`${severity.toLowerCase()}, "${oneLine(title, 300)}"${path ? `, ${oneLine(path, 300)}${line ? `:${line}` : ''}` : ''}${shown ? ` now reads: ${shown}` : ''}`);
  }
  return lines.join('\n');
}

const sentenceOf = (words: string) => (!words || /[.!?…]$/u.test(words) ? words : `${words}.`);
