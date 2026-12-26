import { unseen } from './piece';

/** How far something is, from 0 to 100, for a screen reader: the words beside it say it to everybody else. */
export const Progress = ({ label, percent }: { label: string; percent: number }) => (
  <span {...unseen} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} />
);
