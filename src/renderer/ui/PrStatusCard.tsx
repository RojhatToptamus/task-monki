import { remoteProviderName, remoteWorkLabel, remoteWorkNoun, type RemoteProvider } from '../../shared/remoteWork';
import { deliveryNoun } from '../model/deliveryWords';
import { type buildPrStatusActionState, type PrStatusViewModel } from '../model/prStatus';
import type { PushYourself } from '../model/pushYourself';
import { PullRequestRefresh } from './PullRequestRecord';
import { Button } from '../parts/Button';
import { Code } from '../parts/Code';
import { Section } from '../parts/Section';
import { ActionError, ErrorDetail } from '../parts/Notice';
import { Steps } from '../parts/steps';
import { Text } from '../parts/Text';
import { type ActionState } from '../parts/useAction';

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
  createState,
  refreshState,
  onRefresh
}: {
  view: PrStatusViewModel;
  provider: RemoteProvider;
  actionState: ReturnType<typeof buildPrStatusActionState>;
  pushYourself?: PushYourself;
  onConnect?(): void;
  onCreateDraftPr(): void;
  createState?: ActionState;
  refreshState?: ActionState;
  onRefresh(): void;
}) {
  const createReason = view.canCreateDraftPr && actionState.createOrPushDisabled ? actionState.createOrPushReason : undefined;
  const name = pushYourself?.noHost ? 'Push' : remoteWorkLabel(provider, 'PULL_REQUEST');
  // Before a pull request exists, the lead line is the one fact: why opening one is or is not possible.
  const lead = view.leadLine !== createReason ? view.leadLine : undefined;

  return (
    <Section title={name} steps={view.canRefresh ? (
      <PullRequestRefresh updated={view.refreshedLine ? `Updated ${view.refreshedLine}` : undefined} reason={actionState.refreshReason}
        disabled={actionState.refreshDisabled} state={refreshState} noun={remoteWorkNoun(provider, 'PULL_REQUEST')} onRefresh={onRefresh} />
    ) : undefined}>
      <ActionError error={refreshState?.error ?? createState?.error} />
      {view.kind !== 'NO_PR' ? <Text tone="quiet">{view.headline}</Text> : null}
      {lead ? <Text role="note">{lead}</Text> : null}
      {lead && view.push?.output ? <ErrorDetail text={view.push.output} /> : null}
      {pushYourself?.command ? <Code copies={pushYourself.command}>{pushYourself.command}</Code> : null}
      {pushYourself?.connects ? <Steps><Button onPress={onConnect}>{`Connect ${remoteProviderName(pushYourself.connects)}`}</Button></Steps> : null}
      {view.canCreateDraftPr ? (
        <Steps><Button state={createState} held={createReason} disabled={actionState.createOrPushDisabled} onPress={onCreateDraftPr}>{`Create draft ${deliveryNoun(provider)}`}</Button></Steps>
      ) : null}
    </Section>
  );
}
