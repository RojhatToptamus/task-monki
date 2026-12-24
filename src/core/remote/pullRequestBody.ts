import type { Task } from '../../shared/contracts';

/** GitHub takes a description of at most 65,536 characters; this one stays well within it. */
const BODY_LIMIT = 60_000;
/** Every description Task Monki writes ends with this line. */
const CREATED_WITH = 'Created with Task Monki';

/** The description of a task's new draft pull or merge request, for people: the request, the evidence, the agent's summary. */
export function buildPullRequestBody(input: {
  task: Task;
  gitDiffStat?: string;
  agentSummary?: string;
  /** A closing or plain reference to the issue the task was opened from. */
  issueLine?: string;
}): string {
  const request = input.task.prompt.trim().slice(0, 1200);
  const body = [
    `## Summary`,
    '',
    ...(input.issueLine ? [input.issueLine, ''] : []),
    ...(request || !input.issueLine ? [request, ''] : []),
    '## Local evidence',
    '',
    `- Diff stat: ${input.gitDiffStat?.trim().slice(0, 4000) || 'No diff stat captured.'}`,
    '',
    '## Agent summary',
    '',
    input.agentSummary?.trim().slice(0, 8000) || 'No agent final summary captured.',
    ''
  ].join('\n');
  // The last line on every host, however long the rest.
  return `${body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT)}\n` : body}\n${CREATED_WITH}\n`;
}
