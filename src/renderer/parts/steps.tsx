import { Children, createContext, useCallback, useContext, useState, type ReactNode } from 'react';

/** Why a step waits, said once by the place it stands in. A step gives its reason here, and says it itself only where no place does. */
export const StepReasons = createContext<((id: string, reason: string | undefined) => void) | undefined>(undefined);

/** Where the steps of a card stand: at the start on a page, at the end in a chat and in a dialog. */
export const StepSide = createContext<'start' | 'end'>('start');

/**
 * The steps of one place, the main one first, and beside them why one of them waits. Where they stand at the end the main one
 * is the last. `side`: a head has its steps at the end of its line wherever it stands.
 */
export function Steps({ side, children }: { side?: 'end'; children: ReactNode }) {
  const [reasons, setReasons] = useState<Readonly<Record<string, string>>>({});
  const put = useCallback((id: string, reason: string | undefined) => setReasons((now) => {
    if (now[id] === reason) return now;
    const { [id]: _gone, ...others } = now;
    return reason ? { ...others, [id]: reason } : others;
  }), []);
  const placed = useContext(StepSide);
  const last = placed === 'end' && !side;
  const steps = Children.toArray(children);
  const said = [...new Set(Object.values(reasons))].join(' ');
  return (
    <StepReasons.Provider value={put}>
      <div className="p-steps" data-side={side ?? placed}>
        <div className="p-steps__all">{last ? steps.reverse() : steps}</div>
        {said ? <p className="p-steps__reason" aria-hidden="true"><span className="p-small">{said}</span></p> : null}
      </div>
    </StepReasons.Provider>
  );
}
