import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { Text } from './Text';

/**
 * One thing of a list: a sign, its name, a line under it, and at its end a state, a time or controls. It opens a place
 * (`onPress`, `href`), or with `opens` what stands under it, and then it ends in a chevron that turns.
 */
export function Row({ lead, name, code, note, end, steps, label, current, opens, href, onPress, children }: {
  lead?: ReactNode;
  name: ReactNode;
  /** The name is a path or a branch. */
  code?: boolean;
  note?: ReactNode;
  /** What is read at its end. */
  end?: ReactNode;
  /** What is pressed at its end, beside the row's own press. */
  steps?: ReactNode;
  label?: string;
  current?: boolean;
  opens?: boolean;
  href?: string;
  onPress?(): void;
  children?: ReactNode;
}) {
  const content = <>
    {lead}
    <span className="p-row__words">
      <span className="p-row__name" data-code={code || undefined}>{code ? <span className="p-small">{name}</span> : name}</span>
      {note ? <span className="p-row__note">{note}</span> : null}
    </span>
    {end ? <span className="p-row__end">{typeof end === 'string' ? <Text role="note">{end}</Text> : end}</span> : null}
    {opens === undefined ? null : <Icon name="chevron-down" size={13} className="p-row__chevron" />}
  </>;
  return (
    <li className="p-row" data-current={current || undefined}>
      <div className="p-row__line">
        {href ? <a className="p-row__press" href={href} target="_blank" rel="noreferrer" aria-label={label}>{content}</a>
          : onPress ? <button type="button" className="p-row__press" aria-label={label} aria-current={current || undefined} aria-expanded={opens} onClick={onPress}>{content}</button>
          : <div className="p-row__press">{content}</div>}
        {steps}
      </div>
      {children && opens !== false ? <div className="p-row__under">{children}</div> : null}
    </li>
  );
}
