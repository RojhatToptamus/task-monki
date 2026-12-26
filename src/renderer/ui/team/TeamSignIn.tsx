import { useState, type FormEvent, type Ref } from 'react';
import { TextField } from '../../parts/TextField';
import type { HubAccount } from '../../api/platform/platform';
import { groupedCode } from '../../model/formatting';
import { SettingsRow } from '../SettingsPane';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { useAction } from '../../parts/useAction';
import { useHubAccount } from './useHubAccount';

/**
 * The desktop's sign-in to its team's hub, by the hub's device sign-in: the hub's address
 * and Sign in, which opens the hub's page at once, then the code the hub waits to approve, with
 * Cancel and Open hub for a page closed meanwhile. One flow, as rows of the list it stands in, in
 * Settings' Team section and on setup. What fails goes to the page, under its list.
 */
export function TeamSignIn({ hub, stepRef, onError }: {
  hub: HubAccount;
  /** For the page that gives its next step the focus: Sign in, then Open hub, never the Cancel before it. */
  stepRef?: Ref<HTMLElement>;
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
  return pending ? (
    <SettingsRow label="Waiting for approval" description={`Approve this code on ${new URL(pending.verificationUrl).host}`}>
      <div className="tm-team-settings__steps">
        <span className="tm-team-settings__code">
          <code className="tm-team-settings__user-code">{code}</code>
          <IconButton copies={code} label="Copy code" />
        </span>
        <Button state={codeStep.state('cancel')} disabled={Boolean(codeStep.running)} onPress={() => void codeStep.run(reported(async () => hub.cancelSignIn?.()), 'cancel')}>Cancel</Button>
        <Button ref={stepRef} state={codeStep.state('open')} disabled={Boolean(codeStep.running)} onPress={() => void codeStep.run(reported(async () => hub.openSignInPage?.()), 'open')}>Open hub</Button>
      </div>
    </SettingsRow>
  ) : (
    <SettingsRow label="Hub" description="Not signed in">
      <form className="tm-team-settings__form" onSubmit={signIn}>
        <TextField label="Hub" value={hubUrl} placeholder="https://hub.example.com" disabled={Boolean(starting.running)} autoComplete="url" onChange={setHubUrl} />
        <Button ref={stepRef} look="main" state={starting.state()} submits disabled={!hubUrl.trim()}>Sign in</Button>
      </form>
    </SettingsRow>
  );
}
