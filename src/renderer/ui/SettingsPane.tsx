import { Children, useId, type ReactNode, type Ref } from 'react';
import { DisclosureChevron } from './DisclosureChevron';
import { RowsSkeleton, Skeleton } from './Skeleton';

/** One Settings section: a heading, an optional action on its line, then rows or a table. */
export function SettingsPane({
  ref,
  id,
  title,
  action,
  children
}: {
  ref?: Ref<HTMLElement>;
  id: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section ref={ref} id={`settings-panel-${id}`} className="tm-settings__pane tm-flow" aria-labelledby={`settings-heading-${id}`}>
      <header className="tm-settings__pane-head">
        <h2 id={`settings-heading-${id}`}>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/**
 * One setting: its name and an optional line under it on the left, the control on the right. `name`:
 * where its label is more than words (a mark and a name), the row's name as a group.
 */
export function SettingsRow({ ref, label, description, name, children }: {
  ref?: Ref<HTMLDivElement>;
  label: ReactNode;
  description?: ReactNode;
  name?: string;
  children?: ReactNode;
}) {
  return (
    <div ref={ref} className="tm-settings__row" {...(name ? { role: 'group', 'aria-label': name } : {})}>
      <div className="tm-settings__label">
        <span className="tm-settings__k">{label}</span>
        {description ? <span className="tm-settings__description">{description}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** The rows of a list while it is read for the first time. */
export function SettingsSkeleton() {
  return <div aria-busy="true" data-reading=""><Skeleton><RowsSkeleton row="tm-settings__row" lines={2} /></Skeleton></div>;
}

/** A row's state at its right, in muted ink, or the tone of a step the person owes or a failure. */
export function SettingsState({ text, tone, id }: { text: string; tone?: 'waiting' | 'blocked' | undefined; id?: string }) {
  return <span id={id} className={tone ? `tm-settings__state tm-settings__state--${tone}` : 'tm-settings__state'}>{text}</span>;
}

/**
 * A row that opens in place (Settings › Agents, Repositories): its label, its state at the right and
 * a chevron; open, what it holds under it. Which row is open is its list's, so one opens at a time.
 * `name`: the row's name as a group, holding its head and what it opens to.
 */
export function SettingsDisclosureRow({ name, label, state, tone, open, onToggle, children }: {
  name: string;
  label: ReactNode;
  state?: string;
  tone?: 'waiting' | 'blocked' | undefined;
  open: boolean;
  onToggle(): void;
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <div className="tm-settings__item" role="group" aria-label={name}>
      <button type="button" className="tm-settings__item-head" aria-expanded={open} {...(open ? { 'aria-controls': bodyId } : {})} onClick={onToggle}>
        <span className="tm-settings__k">{label}</span>
        {state ? <SettingsState text={state} tone={tone} /> : null}
        <DisclosureChevron />
      </button>
      {open ? <div id={bodyId} className="tm-settings__item-body">{children}</div> : null}
    </div>
  );
}

/**
 * A row whose step needs a line under it (a Git host's code or token field): its label, what stands
 * at its right (`aside`), and under it what its step needs, while it needs it.
 */
export function SettingsItem({ ref, name, label, aside, children }: {
  ref?: Ref<HTMLDivElement>;
  name: string;
  label: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div ref={ref} className="tm-settings__item" role="group" aria-label={name}>
      <div className="tm-settings__item-head">
        <span className="tm-settings__k">{label}</span>
        {aside}
      </div>
      {Children.toArray(children).length ? <div className="tm-settings__item-body">{children}</div> : null}
    </div>
  );
}

/** A group of rows or a table inside a pane, under a quiet label, with an optional action on its line. */
export function SettingsSubsection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className="tm-settings__subsection" aria-labelledby={headingId}>
      <header className="tm-settings__subsection-head">
        <h3 id={headingId}>{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

/** A setting's switch, applied on change; disabled with its reason tied by `describedBy` (DESIGN.md 6.1). */
export function SettingsSwitch({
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
      className={`network-toggle__switch ${checked ? 'network-toggle__switch--on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
