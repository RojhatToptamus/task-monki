import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { moveChoice } from './moveChoice';
import { Tooltip } from './Tooltip';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** Drawn in place of the words, which its tooltip then says. */
  icon?: IconName;
  /** A count or a part of one behind the words. */
  count?: ReactNode;
  disabled?: boolean;
  /** The id of the line that says why it cannot be chosen. */
  describedBy?: string | undefined;
}

/**
 * One of a few choices, all in view (DESIGN.md §10). It is one stop for Tab, and the arrow keys, Home and End choose, as
 * in a group of radio buttons. `sm` stands in a bar; `fills` gives each an equal share of its column.
 */
export function Segmented<T extends string>({ label, labelledBy, value, options, onChange, size, fills, disabled, hint, shortcut }: {
  label?: string;
  labelledBy?: string;
  value: T | undefined;
  options: readonly Segment<NoInfer<T>>[];
  onChange(value: NoInfer<T>): void;
  size?: 'sm';
  fills?: boolean;
  disabled?: boolean;
  /** Why none can be chosen now. */
  hint?: string | undefined;
  /** The key that goes to the next one from anywhere on the page. */
  shortcut?: string;
}) {
  const stop = options.some((option) => option.value === value && !option.disabled) ? value : options.find((option) => !option.disabled)?.value;
  return (
    <div className="segmented" data-size={size} data-fills={fills || undefined} role="group" aria-label={label} aria-labelledby={labelledBy} onKeyDown={moveChoice}>
      {options.map((option) => {
        const says = Boolean(option.icon || shortcut);
        return (
          <Tooltip key={option.value} label={hint ?? (says ? option.label : undefined)} {...(shortcut ? { shortcut } : {})}>
            <button type="button" className="segmented__btn" aria-pressed={option.value === value} disabled={disabled || option.disabled} tabIndex={option.value === stop ? 0 : -1}
              aria-label={option.icon ? option.label : undefined} aria-describedby={option.describedBy} aria-keyshortcuts={shortcut} onClick={() => { if (option.value !== value) onChange(option.value); }}>
              {option.icon ? <Icon name={option.icon} /> : option.label}{option.count !== undefined ? <span className="segmented__count">{option.count}</span> : null}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
