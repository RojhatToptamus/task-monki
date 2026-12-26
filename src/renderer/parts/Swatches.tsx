import { useContext, useId } from 'react';
import type { Board } from '../../shared/contracts';
import { FieldTie } from './Field';
import { Mark } from './Mark';
import { unseen } from './piece';
import { Tooltip } from './Tooltip';

/** One color of a few, all in view as their marks. A tooltip says what each is. */
export function Swatches({ label, value, options, disabled, onChange }: {
  /** Its name, where no `Field` gives it. */
  label?: string;
  value: Board['color'];
  options: readonly { value: Board['color']; label: string }[];
  disabled?: boolean | undefined;
  onChange(value: Board['color']): void;
}) {
  const id = useId();
  const field = useContext(FieldTie);
  return (
    <div className="p-swatches" role="radiogroup" aria-label={label} aria-labelledby={label ? undefined : field.name}>
      {options.map((option) => (
        <Tooltip key={option.value} label={option.label}>
          <label className="p-swatch">
            <input {...unseen} type="radio" name={id} value={option.value} checked={option.value === value} disabled={disabled} aria-label={option.label} onChange={() => onChange(option.value)} />
            <Mark color={option.value} />
          </label>
        </Tooltip>
      ))}
    </div>
  );
}
