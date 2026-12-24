import { useEffect, useId, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import {
  filterRepositoryOptions,
  type RepositoryOption
} from '../model/repositories';
import { usePresence } from './presence';
import { UiChevronDownIcon } from './UiIcons';

interface RepositoryPickerProps {
  options: RepositoryOption[];
  selectedIds: readonly string[];
  disabled?: boolean;
  ariaLabel: string;
  onChange(selectedIds: string[]): void;
}

interface RepositorySelectProps {
  options: readonly RepositoryOption[];
  selectedId: string;
  disabled?: boolean;
  ariaLabel: string;
  /**
   * What each option's second part is, unless the option says: its checkout path, in mono, or a
   * name read from data in the interface face, such as a GitHub repository's owner.
   */
  detail?: 'path' | 'name';
  /** What the closed control says while there are no options. */
  emptyLabel?: string;
  /** Text under the control that says more about the choice, such as who will see the task. */
  describedBy?: string;
  /**
   * Facts the list states about an option beside its second part, each its own muted span, such
   * as the team a runner works for or that it is offline. The closed control does not repeat them.
   */
  optionNotes?(optionId: string): readonly string[];
  onChange(repositoryId: string): void;
}

export function RepositorySelect({
  options,
  selectedId,
  disabled = false,
  ariaLabel,
  detail = 'path',
  emptyLabel = 'No repositories available',
  describedBy,
  optionNotes,
  onChange
}: RepositorySelectProps) {
  const detailClass = (option: RepositoryOption) => `tm-repository-picker__path${(option.detail ?? detail) === 'name' ? ' tm-repository-picker__path--name' : ''}`;
  const [open, setOpen] = useState(false);
  const popover = usePresence(open);
  const [query, setQuery] = useState('');
  const popupId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedOption = options.find((option) => option.id === selectedId);
  const filteredOptions = filterRepositoryOptions(options, query);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    if (disabled) {
      setOpen(false);
      setQuery('');
      return undefined;
    }

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
    };
  }, [disabled, open]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const triggerName = selectedOption?.name ?? (options.length > 0 ? 'Select a repository' : emptyLabel);

  return (
    <div
      className="tm-repository-select"
      ref={rootRef}
      onBlur={(event) => {
        const nextTarget = event.relatedTarget;
        if (open && !(nextTarget instanceof Node && event.currentTarget.contains(nextTarget))) {
          close();
        }
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="tm-repository-select__trigger"
        aria-label={
          selectedOption
            ? `${ariaLabel}: ${selectedOption.name}, ${selectedOption.path}`
            : `${ariaLabel}: ${triggerName}`
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        aria-describedby={describedBy}
        disabled={disabled || options.length === 0}
        onClick={() => {
          setQuery('');
          setOpen((current) => !current);
        }}
      >
        <span className="tm-repository-picker__identity">
          <strong>{triggerName}</strong>
          {selectedOption ? (
            <span className={detailClass(selectedOption)} title={selectedOption.path}>
              {selectedOption.displayPath}
            </span>
          ) : null}
        </span>
        <UiChevronDownIcon open={open} size={13} className="tm-repository-select__chevron" />
      </button>

      {popover.mounted ? (
        <div
          {...popover.props}
          className="tm-repository-select__popover"
          id={popupId}
          role="dialog"
          aria-label={`${ariaLabel} options`}
        >
          <RepositorySearch query={query} disabled={disabled} autoFocus onQueryChange={setQuery} />
          <div className="tm-repository-select__list">
            {filteredOptions.length > 0 ? (
              filteredOptions.map((option) => {
                const selected = option.id === selectedId;
                const notes = optionNotes?.(option.id) ?? [];
                return (
                  <button
                    type="button"
                    className={`tm-repository-select__option ${
                      selected ? 'tm-repository-select__option--selected' : ''
                    }`}
                    key={option.id}
                    aria-label={[option.name, option.path, ...notes].join(', ')}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => {
                      onChange(option.id);
                      close();
                      triggerRef.current?.focus();
                    }}
                  >
                    <span className="tm-repository-picker__identity">
                      <strong>{option.name}</strong>
                      <span className="tm-repository-select__meta">
                        <span className={detailClass(option)} title={option.path}>
                          {option.displayPath}
                        </span>
                        {notes.map((note) => <span key={note} className="tm-repository-select__note">{note}</span>)}
                      </span>
                    </span>
                    <span className="tm-repository-select__check" aria-hidden="true">
                      {selected ? <CheckIcon /> : null}
                    </span>
                  </button>
                );
              })
            ) : (
              <span className="tm-repository-picker__empty" role="status">
                No repositories found.
              </span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RepositoryPicker({
  options,
  selectedIds,
  disabled = false,
  ariaLabel,
  onChange
}: RepositoryPickerProps) {
  const [query, setQuery] = useState('');
  const filteredOptions = filterRepositoryOptions(options, query);
  const selected = new Set(selectedIds);

  const toggle = (repositoryId: string) => {
    onChange(
      selected.has(repositoryId)
        ? selectedIds.filter((candidate) => candidate !== repositoryId)
        : [...selectedIds, repositoryId]
    );
  };

  return (
    <div className="tm-repository-picker">
      <RepositorySearch query={query} disabled={disabled} onQueryChange={setQuery} />
      <div className="tm-repository-picker__list" role="group" aria-label={ariaLabel}>
        {filteredOptions.length > 0 ? (
          filteredOptions.map((option) => {
            const checked = selected.has(option.id);
            return (
              <label className="tm-repository-picker__option" key={option.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(option.id)}
                />
                <span className="tm-repository-picker__identity">
                  <strong>{option.name}</strong>
                  <span className="tm-repository-picker__path" title={option.path}>
                    {option.displayPath}
                  </span>
                </span>
                {option.status !== 'AVAILABLE' ? (
                  <span
                    className={`tm-repository-picker__availability tm-repository-picker__availability--${option.status.toLowerCase()}`}
                  >
                    {formatRepositoryStatus(option.status)}
                  </span>
                ) : null}
              </label>
            );
          })
        ) : (
          <span className="tm-repository-picker__empty" role="status">
            No repositories found.
          </span>
        )}
      </div>
    </div>
  );
}

function RepositorySearch({
  query,
  disabled,
  autoFocus = false,
  onQueryChange
}: {
  query: string;
  disabled: boolean;
  autoFocus?: boolean;
  onQueryChange(query: string): void;
}) {
  return (
    <div className="tm-filefilter__search tm-repository-picker__search">
      <SearchIcon />
      <input
        type="search"
        value={query}
        placeholder="Search repositories"
        aria-label="Search repositories"
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
          }
        }}
      />
      {query ? (
        <button
          type="button"
          className="tm-iconbtn"
          aria-label="Clear repository search"
          disabled={disabled}
          onClick={() => onQueryChange('')}
        >
          <X aria-hidden="true" size={13} />
        </button>
      ) : null}
    </div>
  );
}

function formatRepositoryStatus(status: RepositoryOption['status']): string {
  return status.charAt(0) + status.slice(1).toLocaleLowerCase();
}

function SearchIcon() {
  return <Search aria-hidden="true" className="tm-filefilter__search-icon" size={13} />;
}

function CheckIcon() {
  return <Check aria-hidden="true" size={13} />;
}
