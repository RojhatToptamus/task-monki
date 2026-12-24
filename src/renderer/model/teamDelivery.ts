import type { PersonActor } from '../../shared/collab/actor';
import type { RemoteProvider } from '../../shared/contracts';
import type { DeliveryRequesters } from '../../shared/deliveryAttribution';
import type { DeliveryAuthorship } from '../../shared/taskCommits';
import { deliveryStepFacts, type PrStatusActionState, type PrStatusViewModel } from './prStatus';
import { personName } from './formatting';

/**
 * A runner task's pull request as the task page states it: the desktop's own view, with
 * the reasons that name what the person would do in a checkout of their own (sync it, refresh it,
 * resolve its conflicts) said as the facts they rest on, since the checkout is the runner's.
 */
export function runnerDeliveryView(view: PrStatusViewModel, provider: RemoteProvider): PrStatusViewModel {
  const facts = deliveryStepFacts(provider);
  const fact = (text: string | undefined) => (text ? facts.get(text) ?? text : text);
  return {
    ...view,
    ...(view.leadLine ? { leadLine: fact(view.leadLine) } : {}),
    ...(view.createDraftPrDisabledReason ? { createDraftPrDisabledReason: fact(view.createDraftPrDisabledReason) } : {})
  };
}

/**
 * A runner task's delivery steps: the desktop's action state, with every step held, in its place,
 * while the runner is away (`runnerAwayWords`), since nothing the driver sends reaches it.
 */
export function runnerDeliveryState(state: PrStatusActionState, input: { provider: RemoteProvider; away?: string | undefined }): PrStatusActionState {
  const facts = deliveryStepFacts(input.provider);
  if (input.away) {
    const offline = input.away;
    return {
      ...state, createOrPushDisabled: true, createOrPushReason: offline, refreshDisabled: true, refreshReason: offline,
      investigateDisabled: true, investigateReason: offline, syncDisabled: true, syncReason: offline, pauseReason: offline, hint: offline
    };
  }
  return { ...state, ...(state.createOrPushReason ? { createOrPushReason: facts.get(state.createOrPushReason) ?? state.createOrPushReason } : {}) };
}

/**
 * Who stands behind a runner task's pull request, as the Create draft PR dialog lists it to
 * the driver about to open it, one row per fact: who asked for the work, whose requests the agent
 * took, and that the driver authorizes it, the driver as "You". The runner sends the driver alone
 * the people it records.
 */
export function runnerAttributionRows(requesters: DeliveryRequesters, viewerId: string | undefined): Array<{ label: string; value: string }> {
  const names = (people: readonly PersonActor[]) => {
    const said = people.map((person) => (person.personId === viewerId ? 'You' : personName(person.displayName)));
    return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0]!;
  };
  return [
    ...(requesters.requestedBy ? [{ label: 'Requested by', value: names([requesters.requestedBy]) }] : []),
    ...(requesters.requestAuthors.length ? [{ label: 'Changes asked for by', value: names(requesters.requestAuthors) }] : []),
    { label: 'Authorized by', value: 'You' }
  ];
}

/**
 * What the Create draft PR dialog says to a runner task's driver about to open it: the
 * branch's commits the driver did not make, which go out as they are, and are the driver's to look at.
 */
export function runnerAuthorshipNotes(authorship: DeliveryAuthorship): string[] {
  const listed = authorship.commits.slice(0, 3).map((commit) => `${commit.sha.slice(0, 7)} by ${commit.author || commit.email}`);
  const more = authorship.total - listed.length;
  const count = `${authorship.total}${authorship.partial ? ' or more' : ''}`;
  const one = authorship.total === 1 && !authorship.partial;
  return [
    ...(authorship.unreadable ? ['The branch\'s commit authors could not be read'] : []),
    ...(authorship.total > 0
      ? [`${one ? 'A commit' : `${count} commits`} not made by ${authorship.identity.name} go${one ? 'es' : ''} out as ${one ? 'it is' : 'they are'}: ${listed.join(', ')}${more > 0 ? ` and ${more}${authorship.partial ? ' or more' : ''} more` : ''}`]
      : [])
  ];
}
