import { useState, type RefObject } from 'react';
import type { HostClient } from '../api/hostClient';
import { GitHubNotAllowedError } from '../api/serverSteps';
import { ConfirmDialog } from '../parts/Dialog';
import { Canceled, useAction, type Action } from '../parts/useAction';
import { useGitHostLinks } from './gitHostLinks';

/**
 * Asks once for each repository whether a server can use it on GitHub: `run` does a step, and one that was
 * refused for want of the person's yes waits for the answer, then runs again. A canceled question ends the
 * step without a word.
 */
export function useGitHubYes({ facts, allowGitHub }: Pick<HostClient, 'facts' | 'allowGitHub'>) {
  const [asked, setAsked] = useState<{ repository: string; answer(yes: boolean): void }>();
  const allow = useAction();
  const settle = (yes: boolean) => {
    asked?.answer(yes);
    setAsked(undefined);
  };
  return {
    /** The question is open. */
    open: Boolean(asked),
    run: async <T,>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (caught) {
        if (!(caught instanceof GitHubNotAllowedError) || !allowGitHub) throw caught;
        if (!await new Promise<boolean>((answer) => setAsked({ repository: caught.repository, answer }))) throw new Canceled();
        return work();
      }
    },
    dialog: (fallbackReturnFocusRef: RefObject<HTMLElement | null>) => (asked ? (
      <GitHubYesDialog server={facts.name} repository={asked.repository} action={allow} fallbackReturnFocusRef={fallbackReturnFocusRef}
        onCancel={() => settle(false)} onAllow={async () => { await allowGitHub!(asked.repository); settle(true); }} />
    ) : null)
  };
}

function GitHubYesDialog({ server, repository, action, onCancel, onAllow, fallbackReturnFocusRef }: {
  server: string;
  repository: string;
  action: Action;
  onCancel(): void;
  onAllow(): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const login = useGitHostLinks()?.statuses.GITHUB?.account?.login;
  return (
    <ConfirmDialog title={`Let ${server} use ${repository} on GitHub?`} danger={false} action={action} confirmLabel="Allow" busyLabel="Allowing…"
      body={`${gitHubUse('It', login)}`} onCancel={onCancel} onConfirm={onAllow} fallbackReturnFocusRef={fallbackReturnFocusRef} />
  );
}

/** What a server does with a repository on GitHub, and when. `subject`: who a sentence names for it. */
export function gitHubUse(subject: string, login?: string): string {
  return `${subject} reads the repository while its page is open here. It pushes and opens pull requests only when you press${login ? `, as @${login}` : ''}. Your sign-in stays on this computer.`;
}
