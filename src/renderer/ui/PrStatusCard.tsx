import { remoteProviderName, remoteWorkLabel, remoteWorkNoun, type RemoteProvider } from '../../shared/remoteWork';
import { deliveryNoun } from '../model/deliveryWords';
import { type buildPrStatusActionState, type PrStatusViewModel } from '../model/prStatus';
import type { PushYourself } from '../model/pushYourself';
import { CommandWell } from './CommandWell';
import { PullRequestRefresh } from './PullRequestRecord';
import { Steps } from '../parts/steps';
import { Button } from '../parts/Button';
import { ActionError } from '../parts/Notice';
import { type ActionState } from '../parts/useAction';
import { SectionHead } from '../parts/Section';

/**
 * PR Status before a pull request exists: its state when there is one to tell,
 * the facts that decide Create draft, and that action with its reason beside it,
 * where the keyboard reaches it too. Where Task Monki does not push the branch itself, the command
 * that does, and the way to connect its host.
 */
export function PrStatusCard({
  view,
  provider,
  actionState,
  pushYourself,
  onConnect,
  onCreateDraftPr,
  refreshState,
  onRefresh
}: {
  view: PrStatusViewModel;
  provider: RemoteProvider;
  actionState: ReturnType<typeof buildPrStatusActionState>;
  pushYourself?: PushYourself;
  onConnect?(): void;
  onCreateDraftPr(): void;
  refreshState?: ActionState;
  onRefresh(): void;
}) {
  const createReason = view.canCreateDraftPr && actionState.createOrPushDisabled ? actionState.createOrPushReason : undefined;
  const name = pushYourself?.noHost ? 'Push' : remoteWorkLabel(provider, 'PULL_REQUEST');
  // Before a pull request exists, the lead line is the one fact: why opening one is or is not possible.
  const lead = view.leadLine !== createReason ? view.leadLine : undefined;

  return (
    <section className="tm-prstatus" aria-label={name}>
      <SectionHead title={name}>
        {view.canRefresh ? (
          <PullRequestRefresh updated={view.refreshedLine ? `Updated ${view.refreshedLine}` : undefined} reason={actionState.refreshReason}
            disabled={actionState.refreshDisabled} state={refreshState} noun={remoteWorkNoun(provider, 'PULL_REQUEST')} onRefresh={onRefresh} />
        ) : null}
      </SectionHead>
      {view.kind !== 'NO_PR' ? <p className="tm-prstatus__identity"><span className="tm-prstatus__state">{view.headline}</span></p> : null}
      {lead ? <p className="tm-prstatus__fact">{lead}</p> : null}
      {pushYourself?.command ? <CommandWell command={pushYourself.command} /> : null}
      {pushYourself?.connects ? (
        <Steps><Button onPress={onConnect}>{`Connect ${remoteProviderName(pushYourself.connects)}`}</Button></Steps>
      ) : null}
      {view.canCreateDraftPr ? (
        <Steps><Button held={createReason} disabled={actionState.createOrPushDisabled} onPress={onCreateDraftPr}>{`Create draft ${deliveryNoun(provider)}`}</Button></Steps>
      ) : null}
      <ActionError error={refreshState?.error} />
    </section>
  );
}
