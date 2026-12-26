import { forwardRef, useImperativeHandle, useRef } from 'react';
import { Icon } from './Icon';
import { IconButton } from './IconButton';

/**
 * The one search field of a page (DESIGN.md 10): a quiet field without a rim. Its placeholder names what it
 * searches. Escape clears it first and then leaves it.
 */
export const SearchField = forwardRef<HTMLInputElement, {
  label: string;
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  /** It starts with the focus, where searching is why the surface opened. */
  starts?: boolean;
  onKeyDown?(event: React.KeyboardEvent<HTMLInputElement>): void;
}>(function SearchField({ label, value, onChange, disabled, starts, onKeyDown }, ref) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  return (
    <div className="tm-search p-tight">
      <Icon name="search" />
      <input ref={input} type="search" aria-label={label} placeholder={label} value={value} disabled={disabled} autoFocus={starts} autoComplete="off" spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          if (value) {
            event.preventDefault();
            event.stopPropagation();
            onChange('');
          } else input.current?.blur();
        }} />
      {value && !disabled ? (
        <IconButton icon="close" label="Clear" onPress={() => { onChange(''); input.current?.focus(); }} />
      ) : null}
    </div>
  );
});
