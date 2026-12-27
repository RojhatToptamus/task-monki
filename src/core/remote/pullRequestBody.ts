import { PULL_REQUEST_DESCRIPTION_MAX_LENGTH } from '../../shared/contracts';

/** What Task Monki proposes ends with this line, on every host and however long the rest. */
const CREATED_WITH = 'Created with Task Monki';
const SUMMARY_LIMIT = 8_000;
/** The headings under which a template asks what changed. */
const ASKS_FOR_THE_SUMMARY = /^(?:(?:proposed |pull request |merge request |pr |mr )?(?:summary|description|overview|changes)|(?:summary|description|overview) of .+|what\b.*)$/iu;

/**
 * The description that Task Monki proposes for a task's new pull or merge request, written for the
 * people who read it there: the issue, what changed in the agent's words, then what Task Monki saw of
 * it. A part with nothing to say is left out. Where the repository has a template, that is the text,
 * and the summary stands under its heading for it.
 */
export function buildPullRequestBody(input: {
  /** A closing or plain reference to the issue the task was opened from. */
  issueLine?: string | undefined;
  agentSummary?: string | undefined;
  /** The task's folder, whose place on this computer nobody else has. */
  worktreePath?: string | undefined;
  /** Open findings of the agent review of exactly this change. */
  openFindings?: number | undefined;
  template?: string | undefined;
}): string {
  const summary = withoutLocalFiles(input.agentSummary?.trim() ?? '', input.worktreePath).slice(0, SUMMARY_LIMIT).trim();
  const { openFindings } = input;
  const parts = input.template
    ? [input.issueLine, withSummary(input.template.trim(), summary)]
    : [
        input.issueLine,
        summary,
        openFindings === undefined ? undefined
          : `## Checks\n\n- Agent review: ${openFindings === 0 ? 'no' : openFindings} open ${openFindings === 1 ? 'finding' : 'findings'}`
      ];
  const text = parts.filter(Boolean).join('\n\n').slice(0, PULL_REQUEST_DESCRIPTION_MAX_LENGTH - CREATED_WITH.length - 2).trimEnd();
  return text ? `${text}\n\n${CREATED_WITH}` : CREATED_WITH;
}

function withSummary(template: string, summary: string): string {
  if (!summary) return template;
  const lines = template.split('\n');
  const heading = lines.findIndex((line) => {
    const words = /^#{1,6}\s+(.+)$/u.exec(line)?.[1]?.replace(/[^\p{L}\p{N}\s]/gu, '').trim();
    return words !== undefined && ASKS_FOR_THE_SUMMARY.test(words);
  });
  if (heading < 0) return `${summary}\n\n${template}`;
  const rest = lines.slice(heading + 1).join('\n').trim();
  return [...lines.slice(0, heading + 1), '', summary, ...(rest ? ['', rest] : [])].join('\n');
}

/** An agent links the files it names by their place on this computer: such a link opens nowhere else, and tells where this person keeps them. */
function withoutLocalFiles(text: string, worktreePath?: string): string {
  const named = text.replace(/(?<!!)\[([^\]\n]+)\]\((?!https?:|mailto:|#)[^)\n]*\)/giu, (_link, name: string) => (name.includes('`') ? name : `\`${name}\``));
  return worktreePath ? named.replaceAll(`${worktreePath}/`, '').replaceAll(`${worktreePath}\\`, '') : named;
}
