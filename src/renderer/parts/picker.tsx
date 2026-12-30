import { useRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ChoiceList, type ChoiceGroup, type ChoiceListHandle, type ChoiceStep } from './choiceList';
import { Icon } from './Icon';
import { menuPlace, useLayerContainer } from './layerContainer';
import { usePresence } from './presence';
import { Tooltip } from './Tooltip';
import { piece } from './piece';

/**
 * A control that opens the one list of choices under it. The panel keeps its width while the person
 * searches, Escape clears the search and then closes, and the focus returns to the control.
 */
export function Picker({ label, open, onOpenChange, trigger, tooltip, groups, onChoose, search, empty, busy, keepsOpen, side = 'bottom', align, width, steps, onHighlight }: {
  label: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The control: one button, which gets its state and its keys here. */
  trigger: ReactElement;
  /** Said where the control cannot say it, such as why its choice cannot run. */
  tooltip?: string;
  groups: readonly ChoiceGroup[];
  onChoose(value: string): void;
  search?: Parameters<typeof ChoiceList>[0]['search'];
  empty?: ReactNode;
  busy?: boolean;
  /** A choice after which the list stays, because it is a step inside it. */
  keepsOpen?(value: string): boolean;
  side?: 'top' | 'bottom';
  /** By itself a panel stands on the edge of its control that is nearer to the window's edge. */
  align?: 'start' | 'end';
  /** `field`: under a field, as wide as it, its words on the field's words, and eight rows at most. `wide`: for names of any length. */
  width?: 'field' | 'wide';
  /** The settings that belong to the choice, each as one row under the list. */
  steps?: readonly ChoiceStep[];
  /** The choice under the highlight, for a control that shows it before it is chosen. */
  onHighlight?(value: string | undefined): void;
}) {
  const [container, anchor] = useLayerContainer();
  const presence = usePresence(open);
  const list = useRef<ChoiceListHandle>(null);
  const place = useRef<HTMLSpanElement>(null);
  /** The control has the focus again at once, not only when the panel has left. */
  const close = () => {
    onOpenChange(false);
    place.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  const control = <Popover.Trigger asChild aria-haspopup="listbox" onKeyDown={(event) => {
    if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    onOpenChange(true);
  }}>{trigger}</Popover.Trigger>;
  const button = place.current?.querySelector('button');
  const box = button?.getBoundingClientRect();
  const nearer = box && width === 'field' && box.left + box.width / 2 > window.innerWidth / 2 ? 'end' : 'start';
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <span ref={(element) => { place.current = element; anchor(element); }} className="p-picker">{tooltip ? <Tooltip label={tooltip}>{control}</Tooltip> : control}</span>
      {presence.mounted ? (
        <Popover.Portal forceMount container={container}>
          <Popover.Content forceMount {...piece('menu')} className="p-menu" data-width={width} aria-label={label} align={align ?? nearer} {...menuPlace(button, side, true)} collisionPadding={8} {...presence.props}
            onOpenAutoFocus={(event) => { event.preventDefault(); list.current?.focus(); }}
            onEscapeKeyDown={(event) => { event.preventDefault(); if (!list.current?.clear()) close(); }}
            // The surface around the control has its own Escape.
            onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}>
            <ChoiceList ref={list} label={label} groups={groups} {...(steps?.length ? { steps: steps.map((step) => ({ ...step, onChoose: (value: string) => { step.onChoose(value); close(); } })) } : {})} {...(search ? { search } : {})} {...(empty !== undefined ? { empty } : {})} {...(busy ? { busy } : {})} {...(onHighlight ? { onActive: (_id: string | undefined, value: string | undefined) => onHighlight(value) } : {})}
              onChoose={(value) => { onChoose(value); if (!keepsOpen?.(value)) close(); }} />
          </Popover.Content>
        </Popover.Portal>
      ) : null}
    </Popover.Root>
  );
}

/** The control of a `Picker`, showing what is chosen: among tools a quiet value (`chip`), in a sentence one of its words (`word`), and in a form or a row a field, as wide as its longest value (`widest`). */
export function PickerControl({ look, label, value, lead, more, widest, blocked, ...control }: {
  look: 'chip' | 'field' | 'word';
  label: string;
  value: string;
  /** A sign before the value, such as a theme's color. */
  lead?: ReactNode;
  /** A second, quiet value that belongs to the first. */
  more?: string | undefined;
  widest?: string;
  /** What is chosen cannot run. */
  blocked?: boolean;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-expanded' | 'aria-busy' | 'disabled'>) {
  if (look === 'word') return <button type="button" {...control} className="p-word" aria-label={label}>{[value, more?.toLocaleLowerCase()].filter(Boolean).join(', ')}</button>;
  return (
    <button type="button" {...control} className={look === 'chip' ? 'p-chip' : 'p-select'} aria-label={label} data-tone={blocked ? 'blocked' : undefined}>
      {lead}
      <span className={look === 'chip' ? 'p-chip__words' : 'p-select__value'} data-widest={widest}><span>{value}</span></span>
      {more ? <span className="p-chip__more">{more}</span> : null}
      <Icon name="chevron-down" size={13} />
    </button>
  );
}
