import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Icon } from './Icon';
import { useLayerContainer } from './layerContainer';
import { RowsSkeleton, Skeleton } from './Skeleton';
import { Empty } from './Empty';
import { piece } from './piece';

/** One thing to choose: its words, and at most one quiet note at the right edge. */
export interface Choice {
  value: string;
  label: string;
  /** What a screen reader says where the words need their context. */
  spoken?: string;
  /** A sign before the words, in every row of the list or in none. */
  lead?: ReactNode;
  /** A quiet part before the words on the same line, such as a file's folder. */
  before?: string;
  note?: string;
  noteTone?: 'waiting' | 'blocked' | 'done';
  /** A second line, where choices are told apart by more than their names. */
  detail?: ReactNode;
  chosen?: boolean;
  /** A step of the list rather than one of its choices. */
  quiet?: true;
  /** Why it cannot be chosen now, in place of its note. */
  blocked?: string;
  /** More that a search finds it by. */
  finds?: string;
}

export interface ChoiceGroup {
  key: string;
  label?: string;
  note?: string;
  choices: readonly Choice[];
  /** Choices behind one quiet row. A search finds them too. */
  more?: { label: string; choices: readonly Choice[] };
  /** Another kind of thing than what stands above it: a line divides them. */
  apart?: true;
}

/** A setting that belongs to what is chosen, as a row at the foot: what it is now, and its own choices beside it. */
export interface ChoiceStep {
  label: string;
  now?: string;
  choices: readonly Choice[];
  onChoose(value: string): void;
}

const STEP = 'step:';
const stepKey = (label: string) => `${STEP}${label}`;
/** The way from the row to its choices may cross another row for this long. */
const CROSSING_MS = 220;

const NO_STEPS: readonly ChoiceStep[] = [];

/** A longer list gets a search on top. In a shorter one, typing goes to the row. */
export const SHORT_LIST = 12;
const TYPING_MS = 700;

export interface ChoiceListHandle {
  /** Whether the list took the key. */
  key(event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'altKey' | 'metaKey' | 'ctrlKey'>): boolean;
  focus(): void;
  /** Clears the search; false where there was nothing to clear. */
  clear(): boolean;
}

/**
 * The one list of choices (DESIGN.md 10): groups, rows, one highlight that the pointer and the keys share, and a check on
 * what is chosen. It stands in a `.p-menu`: under a select, the model button or a message field.
 */
export const ChoiceList = forwardRef<ChoiceListHandle, {
  label: string;
  groups: readonly ChoiceGroup[];
  onChoose(value: string): void;
  /** Names the search. The list finds by itself, or its owner does, who then holds the words. */
  search?: { placeholder: string; query?: string; onQuery?(query: string): void };
  /** What stands in place of the rows once they are read: that there are none, or why. */
  empty?: ReactNode;
  /** The field that keeps the focus, and gives its keys through the handle. */
  driven?: true;
  /** The row under the highlight: the id of its element, and its value. */
  onActive?(id: string | undefined, value: string | undefined): void;
  disabled?: boolean;
  id?: string;
  /** The rows are being read. */
  busy?: boolean;
  steps?: readonly ChoiceStep[];
}>(function ChoiceList({ label, groups, onChoose, search, empty, driven, onActive, disabled, id: givenId, busy, steps = NO_STEPS }, ref) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const typed = useRef({ words: '', at: 0 });
  const [ownQuery, setOwnQuery] = useState('');
  const [active, setActive] = useState<string>();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  /** The row at the foot whose choices are open. */
  const [stepping, setStepping] = useState<string>();
  const crossing = useRef<{ timer: number; to: string }>(undefined);
  const found = search?.query === undefined;
  const query = search?.query ?? ownQuery;
  const total = groups.reduce((count, group) => count + group.choices.length + (group.more?.choices.length ?? 0), 0);
  const searches = Boolean(search && (!found || total > SHORT_LIST));

  const shown = groups.flatMap((group) => {
    const wanted = found ? query.trim().toLocaleLowerCase() : '';
    const matches = (choice: Choice) => `${choice.before ?? ''}${choice.label} ${choice.finds ?? ''} ${group.label ?? ''}`.toLocaleLowerCase().includes(wanted);
    const open = Boolean(wanted) || unfolded.has(group.key) || group.more?.choices.some((choice) => choice.chosen);
    const all = open ? [...group.choices, ...(group.more?.choices ?? [])] : group.choices;
    const choices = wanted ? all.filter(matches) : all;
    // A group without choices says why there are none.
    return choices.length || (!wanted && (group.more || group.note)) ? [{ ...group, choices, folded: open ? undefined : group.more }] : [];
  });
  const foldKey = (key: string) => `more:${key}`;
  const rows = shown.flatMap((group) => [
    ...group.choices.filter((choice) => !choice.blocked).map((choice) => ({ key: choice.value, words: choice.label, choose: () => onChoose(choice.value) })),
    ...(group.folded ? [{ key: foldKey(group.key), words: group.folded.label, choose: () => unfold(group.key, group.folded!.choices) }] : [])
  ]);
  for (const step of steps) rows.push({ key: stepKey(step.label), words: step.label, choose: () => setStepping(stepKey(step.label)) });
  const chosen = shown.flatMap((group) => group.choices).find((choice) => choice.chosen)?.value;
  const place = useRef(0);
  // Where the row that was under the highlight is gone, such as a step that brought more rows, the highlight stays at its place.
  const stands = active === undefined || query ? undefined : rows[Math.min(place.current, rows.length - 1)]?.key;
  const at = rows.find((row) => row.key === active)?.key ?? stands ?? (query ? rows[0]?.key : rows.find((row) => row.key === chosen)?.key ?? rows[0]?.key);
  const optionId = (key: string) => `${id}-${key.replace(/[^\w-]/gu, '_')}`;
  const activeId = at === undefined ? undefined : optionId(at);

  function unfold(key: string, choices: readonly Choice[]) {
    setUnfolded((now) => new Set([...now, key]));
    setActive(choices.find((choice) => !choice.blocked)?.value);
  }
  const move = (to: number) => setActive(rows[(to + rows.length) % rows.length]?.key);
  const focus = () => (field.current ?? list.current)?.focus({ preventScroll: true });
  const stay = () => {
    window.clearTimeout(crossing.current?.timer);
    crossing.current = undefined;
  };
  useEffect(() => () => window.clearTimeout(crossing.current?.timer), []);
  const leaveStep = () => {
    stay();
    setStepping(undefined);
    focus();
  };
  /** The pointer is on a row. Another row than the open one of the foot closes its choices, unless the pointer only crosses it. */
  const point = (key: string) => {
    if (stepping && key !== stepping) {
      if (crossing.current) crossing.current.to = key;
      else crossing.current = { to: key, timer: window.setTimeout(() => { const to = crossing.current!.to; leaveStep(); setActive(to); if (to.startsWith(STEP)) setStepping(to); }, CROSSING_MS) };
      return;
    }
    if (key !== at) setActive(key);
    if (!key.startsWith(STEP)) stay();
    else if (!stepping && crossing.current?.to !== key) {
      stay();
      crossing.current = { to: key, timer: window.setTimeout(() => { crossing.current = undefined; setStepping(key); }, CROSSING_MS / 2) };
    }
  };
  const ask = (words: string) => {
    if (found) setOwnQuery(words);
    else search?.onQuery?.(words);
    setActive(undefined);
  };
  /** Typing without a search goes to the next row that starts with the letters. */
  const type = (letter: string) => {
    const now = Date.now();
    const words = now - typed.current.at > TYPING_MS ? letter : typed.current.words + letter;
    typed.current = { words, at: now };
    const from = rows.findIndex((row) => row.key === at) + (words.length === 1 ? 1 : 0);
    const hit = [...rows.slice(from), ...rows.slice(0, from)].find((row) => row.words.toLocaleLowerCase().startsWith(words.toLocaleLowerCase()));
    if (hit) setActive(hit.key);
  };
  const key: ChoiceListHandle['key'] = (event) => {
    if (!rows.length || event.altKey || event.metaKey || event.ctrlKey) return false;
    const index = rows.findIndex((row) => row.key === at);
    if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index < 0 ? -1 : index - 1);
    else if (event.key === 'ArrowRight' && at?.startsWith(STEP)) setStepping(at);
    else if (event.key === 'Enter' || (event.key === ' ' && !searches && !driven && Date.now() - typed.current.at > TYPING_MS)) rows[index]?.choose();
    else if (searches || driven) return false;
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(-1);
    else if (event.key.length === 1) type(event.key);
    else return false;
    event.preventDefault();
    return true;
  };
  useImperativeHandle(ref, () => ({
    key,
    focus,
    clear: () => {
      if (!query || !searches) return false;
      ask('');
      return true;
    }
  }));
  useEffect(() => { onActive?.(activeId, at); }, [activeId, at, onActive]);
  useLayoutEffect(() => { place.current = Math.max(0, rows.findIndex((row) => row.key === at)); });
  const opened = useRef(false);
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[data-active="true"]');
    const first = row !== null && row !== undefined && row === list.current?.querySelector('[role="option"]');
    // The first row brings the name of its group into view with it. A list opens with what is chosen in its middle.
    if (first) list.current!.scrollTop = 0;
    else row?.scrollIntoView({ block: opened.current ? 'nearest' : 'center' });
    if (row) opened.current = true;
  }, [activeId]);

  const option = (key: string, choice: Pick<Choice, 'label'> & Partial<Choice>, choose: () => void, quiet?: true) => {
    const words = <>{choice.before ? <span className="p-menu__before">{choice.before}</span> : null}{choice.label}</>;
    return (
    <div key={key} id={optionId(key)} role="option" className="p-menu__row" aria-selected={choice.chosen ?? (driven ? key === at : false)} aria-disabled={choice.blocked ? true : undefined}
      aria-label={choice.spoken} aria-describedby={choice.spoken && (choice.blocked ?? choice.note) ? `${optionId(key)}-note` : undefined} data-active={key === at} data-quiet={quiet ?? choice.quiet} onPointerMove={() => { if (!choice.blocked && !disabled && (key !== at || stepping)) point(key); }}
      onPointerDown={(event) => event.preventDefault()} onClick={() => { if (!choice.blocked && !disabled) choose(); }}>
      {choice.lead ? <span className="p-menu__lead" aria-hidden="true">{choice.lead}</span> : null}
      {choice.detail ? <span className="p-menu__copy"><span className="p-menu__words">{words}</span><small>{choice.detail}</small></span> : <span className="p-menu__words">{words}</span>}
      {choice.blocked ?? choice.note ? <span id={`${optionId(key)}-note`} className="p-menu__note" data-tone={choice.blocked ? undefined : choice.noteTone}>{choice.blocked ?? choice.note}</span> : null}
      {choice.chosen ? <Icon name="check" size={13} className="p-menu__check" /> : null}
    </div>
    );
  };
  return <>
    {searches ? (
      <input ref={field} className="p-menu__search" type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={id} aria-activedescendant={activeId}
        aria-label={search!.placeholder} placeholder={search!.placeholder} autoComplete="off" spellCheck={false} value={query} disabled={disabled}
        onChange={(event) => ask(event.target.value)} onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          // Enter chooses here. It never sends the form around the list.
          if (!key(event) && event.key === 'Enter') event.preventDefault();
        }} />
    ) : null}
    <div className="p-menu__body"><div ref={list} id={id} className="p-menu__scroll" role="listbox" aria-label={label} aria-busy={busy || undefined} tabIndex={searches || driven ? undefined : -1} aria-owns={steps.map((step) => optionId(stepKey(step.label))).join(' ') || undefined}
      aria-activedescendant={searches || driven ? undefined : activeId} onKeyDown={searches || driven ? undefined : key}>
      {shown.map((group, index) => (
        <div key={group.key} role="group" aria-label={group.label} className="p-menu__group" data-apart={group.apart && index > 0 ? true : undefined}>
          {group.label ? <p className="p-menu__label" role="presentation"><span>{group.label}</span>{group.note ? <span className="p-menu__note">{group.note}</span> : null}</p> : null}
          {group.choices.map((choice) => option(choice.value, choice, () => onChoose(choice.value)))}
          {group.folded ? option(foldKey(group.key), { label: group.folded.label }, () => unfold(group.key, group.folded!.choices), true) : null}
        </div>
      ))}
      {shown.length ? null : busy ? <Skeleton><RowsSkeleton row="p-menu__row" rows={4} /></Skeleton> : <Empty size="sm">{empty ?? 'Nothing found'}</Empty>}
    </div></div>
    {steps.length ? <div className="p-menu__step">{steps.map((step) => {
      const key = stepKey(step.label);
      return <StepRow key={key} step={step} id={optionId(key)} active={at === key} open={stepping === key} onPoint={() => point(key)} onStay={stay} onOpen={() => { stay(); setActive(key); setStepping(key); }} onLeave={leaveStep} />;
    })}</div> : null}
  </>;
});

function StepRow({ step, id, active, open, onPoint, onStay, onOpen, onLeave }: {
  step: ChoiceStep; id: string; active: boolean; open: boolean; onPoint(): void; onStay(): void; onOpen(): void; onLeave(): void;
}) {
  const [container, anchor] = useLayerContainer();
  const choices = useRef<ChoiceListHandle>(null);
  return (
    <Popover.Root open={open} onOpenChange={(next) => (next ? onOpen() : onLeave())}>
      <Popover.Anchor asChild>
          <div ref={anchor} id={id} role="option" className="p-menu__row" aria-selected={false} aria-haspopup="listbox" aria-expanded={open} aria-label={step.now ? `${step.label}: ${step.now}` : step.label}
            data-active={active || open} onPointerMove={() => { if (!open) onPoint(); else onStay(); }} onPointerDown={(event) => event.preventDefault()} onClick={onOpen}>
            <span className="p-menu__words">{step.label}</span>
            {step.now ? <span className="p-menu__note">{step.now}</span> : null}
            <Icon name="chevron-right" className="p-menu__more" size={13} />
          </div>
      </Popover.Anchor>
      <Popover.Portal container={container}>
        <Popover.Content {...piece('menu')} className="p-menu p-menu--sub" aria-label={step.label} side="right" align="end" sideOffset={4} alignOffset={-4} collisionPadding={8} onPointerMove={onStay}
          onOpenAutoFocus={(event) => { event.preventDefault(); choices.current?.focus(); }} onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => { event.preventDefault(); onLeave(); }}
          onKeyDown={(event) => {
            // The keys of this list are not the keys of the one beside it.
            event.stopPropagation();
            if (event.key !== 'ArrowLeft') return;
            event.preventDefault();
            onLeave();
          }}>
          <ChoiceList ref={choices} label={step.label} groups={[{ key: 'step', choices: step.choices }]} onChoose={(value) => { onLeave(); step.onChoose(value); }} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
