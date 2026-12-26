/** The one switch: applied on change, and disabled with its reason tied by `describedBy` (DESIGN.md 6.1). */
export function Switch({
  label,
  checked,
  disabled = false,
  describedBy,
  onChange
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  describedBy?: string;
  onChange(checked: boolean): void;
}) {
  return (
    <button
      type="button"
      className="tm-switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}
