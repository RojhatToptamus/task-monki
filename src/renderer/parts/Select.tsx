import { useContext, useState, type ComponentProps, type Ref } from 'react';
import { ChoiceList, type ChoiceGroup } from './choiceList';
import { FieldTie } from './Field';
import { Icon } from './Icon';
import { Picker } from './picker';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  note?: string;
  blocked?: string;
  /** More that a search finds it by. */
  finds?: string;
  /** The name over it and those beside it of the same kind, under the ones without a name. */
  group?: string;
}

/** The step's own value, which no option has. */
const STEP = 'step:';

/**
 * The one select (DESIGN.md 10): a field that shows its value and opens the list of choices. Beside a
 * label in a row it is as wide as its widest option, so a choice moves nothing. In a form it fills the field.
 */
export function Select<T extends string>({ label, value, options, onChange, placeholder = 'Choose', disabled, fills, word, showsNote, finds, step, id, describedBy, invalid, buttonRef }: {
  label: string;
  value: T | '';
  options: readonly SelectOption<T>[];
  onChange?(value: T): void;
  placeholder?: string;
  disabled?: boolean;
  /** It takes the width of its place, as a field of a form does. */
  fills?: true;
  /** It is a word of a sentence, which it changes. */
  word?: true;
  /** The closed control says the option's note too, such as where a folder is. */
  showsNote?: true;
  /** Its options can be any number, such as the branches of a repository, so a long list gets a search. */
  finds?: true;
  /** A step under the options, such as making a new one. */
  step?: { label: string; onPress(): void };
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(false);
  const field = useContext(FieldTie);
  const now = options.find((option) => option.value === value);
  const widest = [placeholder, ...options.map((option) => option.label)].reduce((left, right) => (right.length > left.length ? right : left));
  const groups = [...optionGroups(options, value), ...(step ? [{ key: STEP, apart: true as const, choices: [{ value: STEP, label: step.label, quiet: true as const }] }] : [])];
  return <Picker label={label} open={open} onOpenChange={setOpen} groups={groups} width={word ? 'wide' : 'field'} {...(finds ? { search: { placeholder: 'Find' } } : {})} empty="Nothing to choose"
      onChoose={(next) => { if (next === STEP) step?.onPress(); else if (next !== value) onChange?.(next as T); }}
      trigger={word ? <button ref={buttonRef} type="button" role="combobox" className="p-word" aria-label={label} aria-expanded={open} disabled={disabled}>{now?.label ?? placeholder}</button> : (
        <button ref={buttonRef} type="button" role="combobox" id={id ?? field.control} className="p-select" data-fills={fills} data-empty={now ? undefined : true} aria-label={label}
          aria-expanded={open} aria-describedby={describedBy ?? field.help} aria-invalid={invalid || field.invalid || undefined} disabled={disabled}>
          <span className="p-select__value" data-widest={fills ? undefined : widest}><span>{now?.label ?? placeholder}</span></span>
          {showsNote && now?.note ? <span className="p-menu__note p-select__note">{now.note}</span> : null}
          <Icon name="chevron-down" size={13} />
        </button>
      )} />;
}

/** Options as the groups of a list, those without a name first. */
export function optionGroups(options: readonly SelectOption[], value: string): ChoiceGroup[] {
  return [...new Set([undefined, ...options.map((option) => option.group)])].map((label) => ({
    key: label ?? 'options', ...(label ? { label } : {}),
    choices: options.filter((option) => option.group === label).map(({ group: _group, ...option }) => ({ ...option, chosen: option.value === value }))
  })).filter(({ choices }) => choices.length > 0);
}

/** The choices of a select in a form, all in view with their search, where a choice is made by reading them. */
export function SelectList(props: ComponentProps<typeof ChoiceList>) {
  return <div className="p-choices"><ChoiceList {...props} /></div>;
}
