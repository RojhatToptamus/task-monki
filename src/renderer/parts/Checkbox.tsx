import { useContext, useState, type ReactNode } from 'react';
import { SHORT_LIST } from './choiceList';
import { Empty } from './Empty';
import { FieldTie } from './Field';
import { SearchField } from './SearchField';
import { Tooltip } from './Tooltip';

/** Marks a thing, or a part of a form that is sent as a whole. A note under its words explains it. With `among` it is one of several under that name, of which one is marked. */
export function Checkbox({ label, note, among, checked, disabled, onChange }: { label: ReactNode; note?: ReactNode; among?: string; checked: boolean; disabled?: boolean | undefined; onChange(checked: boolean): void }) {
  return (
    <label className="p-check" data-disabled={disabled || undefined}>
      <input type={among ? 'radio' : 'checkbox'} name={among} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}{note ? <small data-words="">{note}</small> : null}</span>
    </label>
  );
}

/** Any number of a few, all in view: beside each other, or with a note under each other. A long list gets a search that `finds` names. */
export function Checkboxes<T extends string>({ label, options, chosen, finds, whole, disabled, onChange }: {
  /** Its name, where no `Field` gives it. */
  label?: string;
  options: readonly { value: T; label: string; note?: string }[];
  chosen: readonly T[];
  finds?: string;
  /** The names have to be read, so each has a line of its own. */
  whole?: boolean;
  disabled?: boolean | undefined;
  onChange(chosen: T[]): void;
}) {
  const field = useContext(FieldTie);
  const [query, setQuery] = useState('');
  const words = query.trim().toLocaleLowerCase();
  const found = words ? options.filter((option) => `${option.label} ${option.note ?? ''}`.toLocaleLowerCase().includes(words)) : options;
  return <>
    {finds && options.length > SHORT_LIST ? <SearchField label={finds} value={query} disabled={disabled ?? false} onChange={setQuery} /> : null}
    <div className="p-checks" role="group" aria-label={label} aria-labelledby={label ? undefined : field.name} data-lines={whole || options.some((option) => option.note) || undefined}>
      {found.map((option) => (
        <Checkbox key={option.value} label={option.label} note={option.note} checked={chosen.includes(option.value)} disabled={disabled}
          onChange={(checked) => onChange(checked ? [...chosen, option.value] : chosen.filter((value) => value !== option.value))} />
      ))}
      {found.length ? null : <Empty size="sm">Nothing found</Empty>}
    </div>
  </>;
}

/** The same in a head, as a sign alone. Its label is its tooltip. */
export function CheckSign({ label, shortcut, checked, onChange }: { label: string; shortcut?: string; checked: boolean; onChange(checked: boolean): void }) {
  return <Tooltip label={label} {...(shortcut ? { shortcut } : {})}><label className="p-checksign"><input type="checkbox" aria-label={label} checked={checked} onChange={(event) => onChange(event.target.checked)} /></label></Tooltip>;
}
