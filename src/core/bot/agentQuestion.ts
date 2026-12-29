import type { AgentUserInputRequest } from '../../shared/agent';
import type { InteractionRequestRecord, TaskSnapshot } from '../../shared/contracts';
import type { BotHost } from './BotHost';
import { oneLine } from './botPrompts';
import { Refusal } from './Refusal';

/** One answer for each question, in their order. A question that takes only its own choices gets one of them as the agent wrote it. */
export function answersTo(questions: AgentUserInputRequest['questions'], answer: string): string[] {
  const given = questions.length === 1 ? [answer] : answer.split('\n').map((line) => line.replace(/^\s*(?:\d+[.):]|[-*])\s*/u, '').trim()).filter(Boolean);
  if (given.length !== questions.length) throw new Refusal(`The agent asks ${questions.length} things at once: answer with one line for each, in their order.`);
  const plain = (text: string) => flat(text).toLowerCase().replace(/[.!"']+$|^["']+/gu, '');
  return questions.map(({ question, options, isOther }, index) => {
    const own = options?.find(({ label }) => plain(label) === plain(given[index]!))?.label;
    if (!own && options?.length && !isOther) throw new Refusal(`"${oneLine(question, 200)}" takes one of these answers, word for word: ${options.map(({ label }) => `"${oneLine(label, 80)}"`).join(', ')}.`);
    return own ?? given[index]!;
  });
}

/** What the agent of a task asks and waits for. */
export const openQuestionOf = ({ interactionRequests }: Pick<TaskSnapshot, 'interactionRequests'>, taskId: string) =>
  interactionRequests.find((request) => request.taskId === taskId && request.type === 'USER_INPUT' && request.status === 'PENDING');

/** The agent of the task goes on with these answers, one for each thing that it asked. */
export async function answerAgent(host: Pick<BotHost, 'work'>, { id, taskId, runId, request }: InteractionRequestRecord, answers: readonly string[]): Promise<void> {
  const { questions } = request as AgentUserInputRequest;
  await host.work.respondToInteraction({
    taskId, runId, interactionRequestId: id,
    decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: Object.fromEntries(questions.map(({ id: key }, index) => [key, [answers[index]!]])) }
  });
}

const flat = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
