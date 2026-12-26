import { useState } from 'react';
import { filterRepositoryOptions, type RepositoryOption } from '../model/repositories';
import { SHORT_LIST } from '../parts/choiceList';
import { SearchField } from '../parts/SearchField';
import { Select } from '../parts/Select';
import { Empty } from '../parts/Empty';

/** The repository of new work: its name, and where it is. */
export function RepositorySelect({ options, selectedId, disabled = false, label, emptyLabel = 'No repositories available', describedBy, optionNotes, onChange }: {
  options: readonly RepositoryOption[];
  selectedId: string;
  disabled?: boolean;
  label: string;
  /** What the closed control says while there are no options. */
  emptyLabel?: string;
  /** Text under the control that says more about the choice, such as who will see the task. */
  describedBy?: string;
  /** Facts about an option in place of its second part, such as that its runner is offline. */
  optionNotes?(optionId: string): readonly string[];
  onChange(repositoryId: string): void;
}) {
  return (
    <Select label={label} value={selectedId} fills showsNote finds disabled={disabled || options.length === 0} onChange={onChange} {...(describedBy ? { describedBy } : {})}
      placeholder={options.length ? 'Select a repository' : emptyLabel}
      options={options.map((option) => {
        const notes = optionNotes?.(option.id) ?? [];
        return { value: option.id, label: option.name, note: notes.length ? notes.join(', ') : option.displayPath, finds: option.path };
      })} />
  );
}

/** The repositories of a saved view: any number of them. */
export function RepositoryPicker({ options, selectedIds, disabled = false, label, onChange }: {
  options: RepositoryOption[];
  selectedIds: readonly string[];
  disabled?: boolean;
  label: string;
  onChange(selectedIds: string[]): void;
}) {
  const [query, setQuery] = useState('');
  const found = filterRepositoryOptions(options, query);
  return (
    <div className="tm-repository-picker">
      {options.length > SHORT_LIST ? <SearchField label="Search repositories" value={query} disabled={disabled} onChange={setQuery} /> : null}
      <div className="tm-repository-picker__list" role="group" aria-label={label}>
        {found.map((option) => (
          <label className="tm-repository-picker__option" key={option.id}>
            <input type="checkbox" checked={selectedIds.includes(option.id)} disabled={disabled}
              onChange={(event) => onChange(event.target.checked ? [...selectedIds, option.id] : selectedIds.filter((id) => id !== option.id))} />
            <span>{option.name}</span>
            <span className="tm-repository-picker__path" title={option.path}>{option.status === 'AVAILABLE' ? option.displayPath : option.status === 'MISSING' ? 'Missing' : 'Invalid'}</span>
          </label>
        ))}
        {found.length === 0 ? <Empty size="sm">Nothing found</Empty> : null}
      </div>
    </div>
  );
}
