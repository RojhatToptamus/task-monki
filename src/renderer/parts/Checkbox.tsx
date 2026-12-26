/** Marks a thing, or a part of a form that is sent as a whole. A note under its words explains it. */
export function Checkbox({ label, note, checked, disabled, onChange }: { label: string; note?: string; checked: boolean; disabled?: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="p-check" data-disabled={disabled || undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}{note ? <small>{note}</small> : null}</span>
    </label>
  );
}
