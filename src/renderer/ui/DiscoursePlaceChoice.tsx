import type { DiscoursePlaces } from '../model/discourseHosts';
import { moveSegment } from './segmentedKeys';

/**
 * Where a new conversation lives, chosen as New task and New Design choose their place:
 * This computer or Runner, then which runner where the team has more than one.
 */
export function DiscoursePlaceChoice({ places, hostId, disabled, onChoose }: {
  places: DiscoursePlaces;
  /** The host the new conversation is on now. */
  hostId: string;
  disabled: boolean;
  onChoose(hostId: string): void;
}) {
  const local = places.options.find((option) => option.local);
  const runners = places.options.filter((option) => !option.local);
  const onRunner = hostId !== local?.hostId;
  const choose = (next: string | undefined) => {
    if (next && next !== hostId) onChoose(next);
  };
  return (
    <div className="tm-discourse-header__place">
      {local && runners.length > 0 ? (
        <div className="segmented" role="group" aria-label="Where the conversation lives" onKeyDown={moveSegment}>
          <button type="button" className="segmented__btn" aria-pressed={!onRunner} disabled={disabled} onClick={() => choose(local.hostId)}>
            This computer
          </button>
          <button type="button" className="segmented__btn" aria-pressed={onRunner} disabled={disabled} onClick={() => choose(runners[0]?.hostId)}>
            Runner
          </button>
        </div>
      ) : null}
      {onRunner && runners.length > 1 ? (
        <select className="tm-discourse-header__runner" aria-label="Runner" value={hostId} disabled={disabled}
          onChange={(event) => choose(event.target.value)}>
          {runners.map((runner) => <option key={runner.hostId} value={runner.hostId}>{runner.name}</option>)}
        </select>
      ) : null}
    </div>
  );
}
