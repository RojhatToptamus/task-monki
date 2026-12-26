import { useState, type FormEvent } from 'react';
import type { HubAccount } from '../../api/platform/platform';
import { groupedCode } from '../../model/formatting';
import { CopyIconButton } from '../../parts/IconButton';
import { SettingsRow } from '../SettingsPane';
import { ActionButton } from '../../parts/Button';
import { useAction } from '../../parts/useAction';
import { useHubAccount } from './useHubAccount';

/**
 * The desktop's sign-in to its team's hub, by the hub's device sign-in: the hub's address
 * and Sign in, which opens the hub's page at once, then the code the hub waits to approve, with
 * Cancel and Open hub for a page closed meanwhile. One flow, as rows of the list it stands in, in
 * Settings' Team section and on setup. Sign in is the page's primary where it is the page's one
 * step, an outline beside another; what fails goes to the page, under its list.
 */
export function TeamSignIn({ hub, step, onError }: {
  hub: HubAccount;
  step: 'primary' | 'outline';
  onError(message: string | undefined): void;
}) {
  const status = useHubAccount(hub)?.status;
  const [hubUrl, setHubUrl] = useState(status?.hubUrl ?? '');
  // Signing in holds the address and its step; the code's Cancel and Open hub hold only for their
  // own work, so they stand ready, and take the focus, while the hub's page opens.
  const starting = useAction();
  const codeStep = useAction<'cancel' | 'open'>();
  const pending = status?.state === 'SIGNING_IN' ? status.signIn : undefined;
  // What fails goes to the page, under its list.
  const reported = (work: () => Promise<unknown>) => async () => {
    onError(undefined);
    try {
      await work();
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'That did not work.');
    }
  };
  const signIn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const start = hub.signIn;
    // The hub's page approves every device sign-in: it opens as soon as there is a code.
    if (hubUrl.trim() && start) {
      void starting.run(reported(async () => {
        await start(hubUrl.trim());
        await hub.openSignInPage?.();
      }));
    }
  };
  if (!hub.signIn || status?.state === 'SIGNED_IN') return null;
  // The code is compared with the hub's page, and copied where that page is open elsewhere.
  const code = pending ? groupedCode(pending.userCode) : '';
  // The next step is marked for the page that gives it the focus: Sign in, then Open hub, never the Cancel before it.
  return pending ? (
    <SettingsRow label="Waiting for approval" description={`Approve this code on ${new URL(pending.verificationUrl).host}`}>
      <div className="tm-team-settings__steps">
        <span className="tm-team-settings__code">
          <code className="tm-team-settings__user-code">{code}</code>
          <CopyIconButton value={code} label="Copy code" size={13} className="tm-iconbtn tm-team-settings__copy" />
        </span>
        <ActionButton action={codeStep} step="cancel" className="outline-button" label="Cancel" disabled={Boolean(codeStep.running)}
          onRun={reported(async () => hub.cancelSignIn?.())} />
        <ActionButton action={codeStep} step="open" className="outline-button" data-next-step label="Open hub" disabled={Boolean(codeStep.running)}
          onRun={reported(async () => hub.openSignInPage?.())} />
      </div>
    </SettingsRow>
  ) : (
    <SettingsRow label="Hub" description="Not signed in">
      <form className="tm-team-settings__form" onSubmit={signIn}>
        <input className="tm-input tm-team-settings__hub" aria-label="Hub" value={hubUrl} placeholder="https://hub.example.com" disabled={Boolean(starting.running)} spellCheck={false} autoComplete="url"
          onChange={(event) => setHubUrl(event.target.value)} />
        <ActionButton action={starting} type="submit" className={step === 'primary' ? 'primary-button' : 'outline-button'} data-next-step label="Sign in"
          disabled={!hubUrl.trim()} />
      </form>
    </SettingsRow>
  );
}
