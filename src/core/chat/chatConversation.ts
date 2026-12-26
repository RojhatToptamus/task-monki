import type { AgentUserInputRequest } from '../../shared/agent';
import { isTurnUnderWay } from '../../shared/chat';
import type { RunRecord, TaskDetailSnapshot } from '../../shared/contracts';
import { HANDOVER_COMMIT_LIMIT, turnAuthor, type HandoverConversation, type HandoverFacts } from './chatPrompts';
import { listTaskCommits } from '../git/TaskCommits';
import { runReplyText } from '../agent/runReply';

/**
 * What was said in a chat, as its next agent and the agents of other chats read it: the person's
 * messages that reached an agent, their answers to its questions, and its final answers. What was
 * set aside by going back is not part of it.
 */
export async function readChatConversation(
  detail: Pick<TaskDetailSnapshot, 'runs' | 'chatMessages' | 'interactionRequests'>,
  chatId: string,
  readArtifact: (artifactId: string) => Promise<string>,
  /** Only what was said before this message, or until this turn ended. */
  options: { beforeMessageId?: string; throughRunId?: string } = {}
): Promise<HandoverConversation> {
  const own = detail.chatMessages.filter((message) => message.chatId === chatId).sort((left, right) => left.order - right.order);
  const last = options.throughRunId ? own.reduce((at, message, index) => (message.runId === options.throughRunId ? index + 1 : at), 0) : 0;
  const end = options.beforeMessageId ? own.findIndex((message) => message.id === options.beforeMessageId) : last || -1;
  const said = (end < 0 ? own : own.slice(0, end)).filter((message) =>
    !message.setAside && !message.sender && ['HANDED_OVER', 'READ', 'NOT_KNOWN'].includes(message.state));
  const spoken = new Set(own.filter((message) => !message.setAside && message.runId).map((message) => message.runId));
  const runs = chatRuns(detail, chatId).filter((run) => end < 0 || spoken.has(run.id));
  const runIds = new Set(runs.map((run) => run.id));
  const answersToQuestions = detail.interactionRequests.flatMap((interaction) => {
    if (!runIds.has(interaction.runId) || interaction.type !== 'USER_INPUT' || interaction.decision?.interactionType !== 'USER_INPUT') return [];
    const { answers } = interaction.decision;
    return [{
      at: interaction.respondedAt ?? interaction.requestedAt,
      text: (interaction.request as AgentUserInputRequest).questions
        .map((question) => `You asked: ${question.question}\nAnswer: ${(answers[question.id] ?? []).join('; ')}`).join('\n\n')
    }];
  });
  const answers = await Promise.all(runs.filter((run) => run.status === 'COMPLETED').map(async (run) => ({
    at: run.endedAt ?? run.startedAt,
    text: await runReplyText(run, readArtifact),
    by: turnAuthor(run)
  })));
  return {
    messages: [...said.map((message) => ({ at: message.createdAt, text: message.text })), ...answersToQuestions]
      .sort((left, right) => left.at.localeCompare(right.at)),
    answers: answers.filter((answer) => answer.text)
  };
}

/** A chat's turns, oldest first, without those that were set aside by going back. */
export function chatRuns(detail: Pick<TaskDetailSnapshot, 'runs' | 'chatMessages'>, chatId: string): RunRecord[] {
  // A start that failed before its agent had the words left nothing in any memory.
  const reached = (run: RunRecord) => Boolean(run.providerTurnId) || isTurnUnderWay(run.status);
  const aside = new Set(detail.chatMessages.filter((message) => message.chatId === chatId && message.setAside && message.runId).map((message) => message.runId));
  return detail.runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT' && run.mode !== 'COMPACTION' && !aside.has(run.id) && reached(run))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
}

/** What Task Monki saw of a task's work: its commits, how its last turn ended, and the last checks. */
export async function readHandoverFacts(
  detail: Pick<TaskDetailSnapshot, 'task' | 'runs' | 'ciRollups'>,
  worktreePath: string,
  git: { baseSha?: string; headSha?: string }
): Promise<HandoverFacts> {
  const lastTurn = detail.task.currentRunId ? detail.runs.find((run) => run.id === detail.task.currentRunId) : undefined;
  const checks = detail.ciRollups
    .filter((rollup) => rollup.iterationId === detail.task.currentIterationId)
    .reduce<(typeof detail.ciRollups)[number] | undefined>((latest, rollup) => (!latest || rollup.observedAt > latest.observedAt ? rollup : latest), undefined);
  const commits = git.baseSha && git.headSha
    ? await listTaskCommits(worktreePath, git.baseSha, git.headSha, HANDOVER_COMMIT_LIMIT)
      .then(({ commits: listed, total }) => ({ total, listed: listed.map(({ sha, subject }) => ({ sha, subject })) }), () => undefined)
    : undefined;
  return { ...(commits ? { commits } : {}), ...(lastTurn ? { lastTurn: { status: lastTurn.status, by: turnAuthor(lastTurn) } } : {}), ...(checks ? { checks } : {}) };
}
