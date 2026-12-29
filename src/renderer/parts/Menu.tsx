import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Icon, type IconName } from './Icon';
import { menuPlace, useLayerContainer } from './layerContainer';
import { usePresence, usePresenceProps, type PresenceState } from './presence';
import { Tooltip } from './Tooltip';
import { piece, pieces } from './piece';

/** What opens a menu: its value in a row of tools or in a form, or its words as a step. With no words it is a sign. */
const LOOKS = { chip: 'p-chip', field: 'p-select', step: 'p-button', word: 'p-word', sign: 'p-iconbutton' } as const;

export interface MenuItem {
  id?: string;
  label: string;
  /** What the step does, in one sentence under its words, where the words cannot say it. */
  description?: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  pressed?: boolean;
  /** A switch: its row says On or Off at the right edge, and a press turns it. */
  on?: boolean;
  /** A quiet word at the right edge, such as a state. */
  meta?: string;
  metaTone?: 'blocked';
  /** The keys that do the same. */
  shortcut?: string;
  /** A short quiet value before the words, such as a step's number. */
  lead?: string;
  /** Where the person is now, such as the stage being read. */
  current?: boolean;
  /** Another kind of step than the one above it: a line divides them. */
  separated?: boolean;
  /** A step inside the menu, such as reading a list: the menu stays open. */
  keepsOpen?: boolean;
  /** A submenu ("Open with"): the item opens these instead of acting. */
  items?: MenuItem[];
  onSelect?(): void;
}

interface MenuBodyOptions {
  id: string;
  selection: 'single' | 'multiple';
  closeOnSelect: boolean;
  /** The name of a single selection's choices, where the menu holds other items beside them. */
  choices?: string;
  /** Where its submenus are drawn: the menu's own container. */
  container?: HTMLElement;
}

function MenuBody({ children }: { children: ReactNode }) {
  return <div className="p-menu__body"><div className="p-menu__scroll">{children}</div></div>;
}

/** Items, groups and submenus, shared by the button menu and the context menu. */
function MenuItems({ items, options }: { items: MenuItem[]; options: MenuBodyOptions }) {
  const { id, selection, closeOnSelect } = options;
  const selected = items.find((item) => item.pressed);
  const selectedValue = selected?.id ?? selected?.label;
  const renderItem = (item: MenuItem, index: number) => {
    const key = `${id}-${index}`;
    const description = item.disabled ? item.disabledReason ?? item.description : item.description;
    const note = item.on === undefined ? item.meta ?? item.shortcut : item.on ? 'On' : 'Off';
    const describedBy = [item.meta ? `${key}-meta` : '', description ? key : ''].filter(Boolean).join(' ');
    const words = description
      ? <span className="p-menu__copy"><span>{item.label}</span><small id={key}>{description}</small></span>
      : <span className="p-menu__words">{item.label}</span>;
    const content = <>
      {item.lead !== undefined ? <span className="p-menu__lead" aria-hidden="true">{item.lead}</span> : null}
      {words}
      {note ? <span className="p-menu__note" id={`${key}-meta`} data-tone={item.metaTone} aria-hidden={item.meta ? undefined : true}>{note}</span> : null}
    </>;
    const separator = item.separated && index > 0 ? <DropdownMenu.Separator className="p-menu__line" /> : null;
    if (item.items) {
      return <Fragment key={item.id ?? item.label}>
        {separator}
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger className="p-menu__row" disabled={item.disabled} aria-describedby={describedBy || undefined} textValue={item.label}>
            {content}
            <Icon name="chevron-right" className="p-menu__more" size={13} />
          </DropdownMenu.SubTrigger>
          <DropdownMenu.Portal container={options.container}>
            <DropdownMenu.SubContent {...piece('menu')} className="p-menu p-menu--sub" sideOffset={4} alignOffset={-4} collisionPadding={8}>
              <MenuBody><MenuItems items={item.items} options={{ ...options, id: key }} /></MenuBody>
            </DropdownMenu.SubContent>
          </DropdownMenu.Portal>
        </DropdownMenu.Sub>
      </Fragment>;
    }
    const props = {
      className: 'p-menu__row',
      'data-danger': item.danger ? true : undefined,
      disabled: item.disabled,
      'aria-label': item.label,
      'aria-describedby': describedBy || undefined,
      'aria-current': item.current ? true : undefined,
      textValue: item.label,
      onSelect: (event: Event) => {
        if (!closeOnSelect || item.keepsOpen) event.preventDefault();
        item.onSelect?.();
      }
    };
    const checked = <>{content}{item.pressed ? <Icon name="check" size={13} className="p-menu__check" /> : null}</>;
    const element = item.on !== undefined ? <DropdownMenu.CheckboxItem checked={item.on} {...props}>{content}</DropdownMenu.CheckboxItem>
      : item.pressed === undefined ? <DropdownMenu.Item {...props}>{content}</DropdownMenu.Item>
      : selection === 'single' ? <DropdownMenu.RadioItem value={item.id ?? item.label} {...props}>{checked}</DropdownMenu.RadioItem>
      : <DropdownMenu.CheckboxItem checked={item.pressed} {...props}>{checked}</DropdownMenu.CheckboxItem>;
    return <Fragment key={item.id ?? item.label}>{separator}{element}</Fragment>;
  };
  if (selection === 'multiple') return <>{items.map(renderItem)}</>;
  // One choice of several: only the choices form the radio group, so the commands after them
  // (Make admin, Remove…) are not announced as part of it.
  const rendered: ReactNode[] = [];
  let run: number[] = [];
  const close = () => {
    if (!run.length) return;
    rendered.push(<DropdownMenu.RadioGroup key={`${id}-choices-${run[0]}`} value={selectedValue} aria-label={options.choices}>
      {run.map((index) => renderItem(items[index]!, index))}
    </DropdownMenu.RadioGroup>);
    run = [];
  };
  items.forEach((item, index) => {
    if (item.pressed !== undefined && !item.items) run.push(index);
    else {
      close();
      rendered.push(renderItem(item, index));
    }
  });
  close();
  return <>{rendered}</>;
}

/** A value among the tools of a field that cannot be changed there. */
export function StillChip({ children }: { children: ReactNode }) {
  return <span className="p-chip p-chip--still">{children}</span>;
}

/**
 * A menu that fades takes no focus. Its step may have opened a field, such as a name's, and Radix would draw the focus back
 * into the menu as the pointer leaves the item.
 */
const fading = (state: PresenceState) => ({ inert: state === 'closed' ? true : undefined });

/**
 * The one menu of steps (DESIGN.md 10), on Radix: a button and what it opens. With `trigger` the button shows its value
 * (`chip` among tools, `field` in a form, `word` in a sentence) or is a step in words (`step`), and without it a sign. A menu of choices that a person
 * searches is a `Picker`.
 */
export function Menu({ className, look = 'chip', selection = 'multiple', choices, align = 'end', side = 'top', wide = false, disabled, label, tooltip, trigger, icon, items, note, open, closeOnSelect = true, onOpenChange }: {
  /** Places the button in its row; its look is `look`. */
  className?: string;
  look?: 'chip' | 'field' | 'step' | 'word';
  selection?: 'single' | 'multiple';
  /** With a single selection beside other items, the choices' name ("Access"). */
  choices?: string;
  align?: 'start' | 'end';
  /** Preferred side; Radix flips it when the window has no room. */
  side?: 'top' | 'bottom';
  /** The wider menu, for names of any length. */
  wide?: boolean;
  disabled?: boolean | undefined;
  label: string;
  /** Names a sign; a button that shows its value or its words needs none. */
  tooltip?: string;
  /** The value or the words of the button. */
  trigger?: ReactNode;
  /** The sign, where the button has no words, or before the words of a step. */
  icon?: IconName;
  items: MenuItem[];
  /** One quiet line under the items that explains a limit shared by several of them, or an error. */
  note?: string;
  open?: boolean;
  closeOnSelect?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  const id = useId();
  const [container, anchor] = useLayerContainer();
  // The menu stays mounted while it leaves, so a reopening turns it back from where it is.
  const [ownOpen, setOwnOpen] = useState(false);
  const shown = open ?? ownOpen;
  const presence = usePresence(shown);
  const control = useRef<HTMLButtonElement>(null);
  const drawn = LOOKS[trigger === undefined ? 'sign' : look];
  const button = <DropdownMenu.Trigger asChild>
    <button ref={(element) => { control.current = element; anchor(element); }} type="button" className={className ? `${drawn} ${className}` : drawn} aria-label={label} disabled={disabled} data-fills={look === 'field' || undefined} data-look={look === 'step' ? 'plain' : undefined}>
      {trigger === undefined ? <><Icon name={icon ?? 'more'} /><Icon name={icon ?? 'more'} size={13} /></> : look === 'step' ? <>{icon ? <Icon name={icon} /> : null}{trigger}</> : look === 'word' ? trigger
        : <><span className="p-chip__words">{trigger}</span><Icon name="chevron-down" size={13} /></>}
    </button>
  </DropdownMenu.Trigger>;
  return <DropdownMenu.Root modal={false} open={shown} onOpenChange={(next) => { setOwnOpen(next); onOpenChange?.(next); }}>
    {tooltip ? <Tooltip label={tooltip}>{button}</Tooltip> : button}
    {presence.mounted ? <DropdownMenu.Portal forceMount container={container}>
      {/* 4px off the trigger, as a submenu is: the insets a trigger keeps in its bar (6, 8) would set the menu's edge on the bar's line. */}
      <DropdownMenu.Content forceMount {...piece('menu')} className="p-menu" data-width={wide ? 'wide' : undefined} aria-label={label}
        aria-describedby={note ? `${id}-note` : undefined} align={align} {...menuPlace(control.current, side)} collisionPadding={8}
        {...presence.props} {...fading(presence.props['data-state'])}>
        <MenuBody><MenuItems items={items} options={{ id, selection, closeOnSelect, ...(choices ? { choices } : {}), ...(container ? { container } : {}) }} /></MenuBody>
        {note ? <p className="p-menu__foot" id={`${id}-note`}>{note}</p> : null}
      </DropdownMenu.Content>
    </DropdownMenu.Portal> : null}
  </DropdownMenu.Root>;
}

/**
 * The same menu opened at a point, for a right-click: an invisible anchor at the pointer
 * stands in for the trigger. Scrolling anything outside the menu closes it. Its owner shows it in a
 * `Presence`, so it leaves as the button menu does.
 */
export function ContextMenu({ label, position, items, onClose }: {
  label: string;
  position: { x: number; y: number };
  items: MenuItem[];
  onClose(): void;
}) {
  const id = useId();
  const presence = usePresenceProps();
  useEffect(() => {
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest(pieces('menu')))) onClose();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return <DropdownMenu.Root modal={false} open={presence['data-state'] === 'open'} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DropdownMenu.Trigger asChild>
      <span className="p-menu-anchor" aria-hidden="true" style={{ left: position.x, top: position.y }} />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal forceMount>
      <DropdownMenu.Content forceMount {...piece('menu')} className="p-menu" data-at="pointer" aria-label={label} side="bottom" align="start" sideOffset={2} collisionPadding={8}
        {...presence} {...fading(presence['data-state'])}>
        <MenuBody><MenuItems items={items} options={{ id, selection: 'multiple', closeOnSelect: true }} /></MenuBody>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
