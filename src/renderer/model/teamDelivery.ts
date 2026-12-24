import type { PersonActor } from '../../shared/collab/actor';
import type { DeliveryRequesters } from '../../shared/deliveryAttribution';
import type { DeliveryAuthorship } from '../../shared/taskCommits';
import type { PrStatusActionState } from './prStatus';
import { personName } from './formatting';

/**
 * A runner task's delivery steps: the desktop's action state, with every step held, in its place,
 * while the runner is away (`runnerAwayWords`), since nothing the driver sends reaches it.
 */
export function runnerDeliveryState(state: PrStatusActionState, input: { away?: string | undefined }): PrStatusActionState {
  if (input.away) {
    const offline = input.away;
    return {
      ...state, createOrPushDisabled: true, createOrPushReason: offline, refreshDisabled: true, refreshReason: offline,
      investigateDisabled: true, investigateReason: offline, syncDisabled: true, syncReason: offline, pauseReason: offline, hint: offline
    };
  }
  return state;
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
