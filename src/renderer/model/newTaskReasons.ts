/** What This computer's new task waits on, besides its text: each stops Create task until it settles. */
export interface LocalCreationState {
  repositoryChosen: boolean;
  refining: boolean;
  /** Models being read for the chosen agent, or a read that failed. */
  models: 'idle' | 'loading' | 'failed';
  agentChosen: boolean;
  /** A model chosen, or one Start may choose later (an agent not ready yet, with no files). */
  modelSettled: boolean;
  /** Files still being added, one that failed, or files the chosen agent or model cannot take. */
  attachments: 'idle' | 'busy' | 'failed' | 'refused';
}

/**
 * Why This computer's Create task waits, in the few words said beside it, or nothing when it can go:
 * New work's text first, then what the form is still settling.
 */
export function localBlock(text: { title: string; prompt: string } | undefined, state: LocalCreationState): string | undefined {
  const textReason = text ? taskTextBlock(text.title, text.prompt) : undefined;
  if (textReason) return textReason;
  if (!state.repositoryChosen) return 'Choose a repository';
  if (state.refining) return 'Refining…';
  if (state.models === 'loading') return 'Loading models…';
  if (state.models === 'failed') return 'Models could not be loaded';
  if (!state.agentChosen) return 'Choose an agent';
  if (!state.modelSettled) return 'Choose a model';
  if (state.attachments === 'busy') return 'Adding files…';
  if (state.attachments === 'failed') return 'Remove the files that failed';
  if (state.attachments === 'refused') return 'Remove attachments first';
  return undefined;
}

/**
 * Why a new task's text cannot go yet, in the few words said beside Create task. This computer's New
 * work and Runner say it the same way, for the one draft they share.
 */
export function taskTextBlock(title: string, prompt: string): string | undefined {
  if (!title.trim()) return 'Needs a title';
  if (!prompt.trim()) return 'Needs a description';
  return undefined;
}

/**
 * What is true when a creation got no answer: the task may exist, and what the person can do
 * about it. `retry` when sending the same creation again is possible; otherwise `where` the task
 * would be. The cause follows when there is one.
 */
export function creationUnconfirmed(
  options: ({ retry: true } | { retry: false; where: string }) & { detail?: string; subject?: string }
): string {
  const next = options.retry ? 'Retrying sends the same one.' : `It would be on ${options.where}.`;
  return [`${options.subject ?? 'The task'} may have been created.`, next, options.detail].filter(Boolean).join(' ');
}
