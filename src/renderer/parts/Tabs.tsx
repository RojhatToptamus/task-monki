import type { ReactNode } from 'react';
import { moveChoice } from './moveChoice';

export interface TabOption<T extends string> {
  value: T;
  label: string;
  id: string;
  panelId: string;
  /** A small sign before the words, such as a saved view's color. */
  marker?: ReactNode;
}

/** The parts of one page as words on a line (DESIGN.md §10). The chosen one takes the line under it. */
export function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T | undefined; options: readonly TabOption<NoInfer<T>>[]; onChange(value: NoInfer<T>): void }) {
  return (
    <div className="tm-tabs" role="tablist" aria-label={label} onKeyDown={moveChoice}>
      {options.map((option) => (
        <button key={option.value} id={option.id} type="button" className="tm-tab" role="tab" aria-selected={option.value === value} aria-controls={option.panelId}
          tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>{option.marker}{option.label}</button>
      ))}
    </div>
  );
}
