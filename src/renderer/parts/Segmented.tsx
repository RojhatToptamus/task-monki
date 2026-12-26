import { useContext, useId, type ReactNode } from 'react';
import { FieldTie } from './Field';
import { Icon, type IconName } from './Icon';
import { moveChoice } from './moveChoice';
import { spokenKeys } from './shortcut';
import { Tooltip } from './Tooltip';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** Drawn in place of the words, which its tooltip then says. */
  icon?: IconName;
  /** A count or a part of one behind the words. */
  count?: ReactNode;
  /** Why this one cannot be chosen now. The keys reach it, and it says so. */
  held?: string | undefined;
  disabled?: boolean;
  describedBy?: string | undefined;
}

/**
 * One of a few, all in view (DESIGN.md §10): a value, or with `panel` which view that panel shows. It is one stop for Tab,
 * and the arrow keys, Home and End choose. `fills` gives each an equal share of its column.
 */
export function Segmented<T extends string>({ label, labelledBy, value, options, panel, onChange, fills, disabled, held, shortcut }: {
  size?: 'sm';
  hint?: string | undefined;
  /** Its name, where no `Field` gives it. */
  label?: string;
  labelledBy?: string;
  value: T | undefined;
  options: readonly Segment<NoInfer<T>>[];
  /** The id of the panel whose view it changes. */
  panel?: string;
  onChange(value: NoInfer<T>): void;
  fills?: boolean;
  disabled?: boolean | undefined;
  /** Why none can be chosen now. */
  held?: string | undefined;
  /** The key that goes to the next one from anywhere on the page. */
  shortcut?: string;
}) {
  const id = useId();
  const field = useContext(FieldTie);
  const stop = options.some((option) => option.value === value) ? value : options.find((option) => !option.held)?.value;
  return (
    <div className="segmented" data-fills={fills || undefined} role={panel ? 'tablist' : 'radiogroup'} aria-label={label} aria-labelledby={labelledBy ?? (label ? undefined : field.name)} aria-describedby={field.help} onKeyDown={moveChoice}>
      {options.map((option) => {
        const chosen = option.value === value;
        const waits = held ?? option.held;
        const names = option.icon || shortcut ? option.label : undefined;
        return (
          <Tooltip key={option.value} label={waits ?? names} {...(shortcut && !waits ? { shortcut } : {})}>
            <button type="button" className="segmented__btn" role={panel ? 'tab' : 'radio'} {...(panel ? { 'aria-selected': chosen, 'aria-controls': panel } : { 'aria-checked': chosen })} data-chosen={chosen || undefined}
              disabled={disabled || option.disabled} aria-disabled={waits ? true : undefined} tabIndex={option.value === stop ? 0 : -1} aria-label={option.icon ? option.label : undefined} aria-keyshortcuts={shortcut ? spokenKeys(shortcut) : undefined} aria-describedby={waits ? `${id}-${option.value}` : undefined}
              onClick={() => { if (!chosen && !waits) onChange(option.value); }}>
              {option.icon ? <Icon name={option.icon} /> : option.label}{option.count !== undefined ? <span className="segmented__count">{option.count}</span> : null}
              {waits ? <span id={`${id}-${option.value}`} hidden>{waits}</span> : null}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
