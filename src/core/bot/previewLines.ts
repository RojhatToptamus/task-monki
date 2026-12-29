import type { PreviewReport } from './BotHost';

const LOG_LINES = 60;
const MOST_OF_LOG = 6_000;
const MOST_OF_RECIPE = 4_000;

/** Where a preview stands, in the app's own words. */
export function previewState({ snapshot, attempt, current }: Pick<PreviewReport, 'snapshot' | 'attempt' | 'current'>, when: (iso: string) => string): string {
  const { status, approval, restartReview, hasConfigurationFile } = snapshot;
  const files = current === undefined ? 'The app does not know whether its files changed since' : current ? 'Its files are as they were then' : 'Files changed since then';
  if (approval) return 'A start of it waits for the person: they have to press "Approve and start".';
  if (restartReview) return 'A restart of it waits for the person to approve it.';
  if (!attempt) return hasConfigurationFile ? 'It is set up, and nobody started it since the app was opened.' : 'It was never set up: there is no preview.yaml.';
  const before = status?.active && status.active.id !== attempt.id && status.url ? ` The version before still runs at ${status.url}.` : '';
  switch (attempt.state) {
    case 'starting': return `It starts since ${when(attempt.startedAt)} and is not ready yet.${before}`;
    case 'ready': return `It runs since ${when(attempt.readyAt ?? attempt.startedAt)}${status?.url ? ` at ${status.url}` : ''}. ${files}.`;
    case 'failed': return `It failed. The start was at ${when(attempt.startedAt)}. ${files}.${before}`;
    case 'cleanup-incomplete': return `It ended and did not stop whole. The start was at ${when(attempt.startedAt)}.`;
    default: return `It does not run: it was stopped. The start was at ${when(attempt.startedAt)}.${before}`;
  }
}

/** What the preview itself, its recipe and the project say: words from outside. */
export function previewLines({ snapshot, attempt, needs = [], file, log }: PreviewReport): string[] {
  const { diagnosis, configurationError } = snapshot;
  const services = Object.entries(attempt?.services ?? {});
  const parts = [
    ...(configurationError ? [`The app cannot use the recipe: ${configurationError}`] : []),
    ...(needs.length ? [`A start still needs: ${needs.join(', ')}`] : []),
    ...(diagnosis ? [`What the app makes of the failure: ${diagnosis.title}. ${diagnosis.summary}`, `It saw: ${diagnosis.observed}`, diagnosis.unknown] : attempt?.error ? [`It saw: ${attempt.error.message}`] : []),
    ...services.map(([id, { type, state, url, waitingFor, error }]) =>
      `${id} (${type}): ${state}${url ? `, ${url}` : ''}${waitingFor?.length ? `, waits for ${waitingFor.join(', ')}` : ''}${error ? `, ${error.message}` : ''}`),
    ...(attempt ? ['', ...endOf(log)] : []),
    ...(file ? ['', `${file.name}:`, file.text.trimEnd().slice(0, MOST_OF_RECIPE), ...(file.text.trimEnd().length > MOST_OF_RECIPE ? ['(It goes on.)'] : [])] : [])
  ];
  return parts.join('\n').trim().split('\n');
}

/** The end counts: it says why something stopped. */
function endOf(log: PreviewReport['log']): string[] {
  if (!log) return ['There is no log of it.'];
  const all = log.text.trimEnd().split('\n');
  const shown: string[] = [];
  for (let length = 0, at = all.length - 1; at >= 0 && shown.length < LOG_LINES; at -= 1) {
    length += all[at]!.length + 1;
    // One line alone can be longer than all the room.
    if (length > MOST_OF_LOG) {
      if (!shown.length) shown.unshift(`…${all[at]!.slice(-MOST_OF_LOG)}`);
      break;
    }
    shown.unshift(all[at]!);
  }
  return [`${log.whole && shown.length === all.length ? 'The log' : 'The end of the log'}${log.source ? ` of ${log.source}` : ''}:`, ...shown];
}
