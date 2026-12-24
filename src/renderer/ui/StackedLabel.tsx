/**
 * A control's labels in one cell with one shown, so a change of label ("Start" to "Starting…")
 * keeps the control's width (DESIGN.md §6.3). The shown label starts where an icon leads it, or
 * sits centred in a control without one.
 */
export function StackedLabel(props: { shown: string; labels: readonly string[]; centred?: boolean }) {
  return <span className={`tm-stacked-label${props.centred ? ' tm-stacked-label--centred' : ''}`}>
    {props.labels.map((label) => <span key={label} aria-hidden={label === props.shown ? undefined : true}>{label}</span>)}
  </span>;
}
