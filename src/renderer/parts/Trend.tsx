import { useRef, type CSSProperties } from 'react';
import { labelShare, trendLabels, trendPlaces, type TrendValue } from './trendShape';

/** A place where the number moved, and what moved it. */
export interface TrendPoint extends TrendValue {
  label: string;
  onPress(): void;
}

/**
 * A number over time as one line, with its target as dots. The first reading is a dot. A point on it is what moved the number, and leads there. In a row of a
 * list it is a small line without points. A new value draws its piece, and nothing else in it moves.
 */
export function Trend({ label, values, target, points = [] }: {
  /** The numbers in words, for a screen reader. */
  label: string;
  /** The oldest first. */
  values: readonly TrendValue[];
  target?: number | undefined;
  points?: readonly TrendPoint[];
}) {
  const known = useRef(values.length);
  if (!values.length) return null;
  const { places, target: goal } = trendPlaces(values, target);
  const marks = points.map(({ at }) => places[values.findIndex((value) => value.at === at)]!);
  const labels = trendLabels(places, marks, goal);
  // One reading is a dot: a line would say that there were others.
  const line = [...places, ...(places.length === 1 ? places : [])].map(({ x, y }, index) => `${index ? 'L' : 'M'}${x} ${y}`).join('');
  const grew = values.length > known.current;
  return (
    <div className="p-trend" data-named={points.length ? '' : undefined} style={{ '--p-share': `${labelShare(points.length)}%` } as CSSProperties}>
      <svg key={values.length} viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={label} data-grew={grew || undefined} style={{ '--p-trend-new': `${100 - (places.at(-2)?.x ?? 0)}%` } as CSSProperties}>
        {goal === undefined ? null : <path className="p-trend__target" d={`M0 ${goal}H100`} />}
        <path className="p-trend__line" data-one={places.length === 1 || undefined} d={line} />
      </svg>
      {points.map((point, index) => (
        <button key={point.at} type="button" className="p-trend__point" data-last={index === points.length - 1 || undefined} data-side={labels[index]!.side} data-shown={labels[index]!.shown || undefined}
          style={{ '--p-x': `${marks[index]!.x}%`, '--p-y': `${marks[index]!.y}%`, '--p-over': `${labels[index]!.y}%` } as CSSProperties} onClick={point.onPress}><i /><span>{point.label}</span></button>
      ))}
    </div>
  );
}
