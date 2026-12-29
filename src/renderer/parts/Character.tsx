import { Component, createRef, isValidElement, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type Ref } from 'react';
import type { CharacterId, Presence } from '../../shared/bot';
import { createDamla, damlaStill, type Damla, type DamlaState } from '../character/damla/damla';
import { FieldTie } from './Field';
import { captureExpandOrigin, endMotion, playExpandMotion, playRide, type ExpandMotion, type ExpandOrigin } from './expandMotion';
import { piece, pieces, unseen } from './piece';
import { Tooltip } from './Tooltip';

export type CharacterKind = Exclude<CharacterId, 'none'>;

/** The canvas is wider than the body: drops, shadow and light stand around it, and so much of it hangs over the edge. */
const CANVAS = 1.67;
const HANGS = 0.18;
/** From here on it is the main thing of its page. */
const LARGE = 64;
/** A change that is over sooner is not worth a word to a screen reader. */
const SAID_AFTER_MS = 2_000;

export interface CharacterHandle {
  /** The person's message or press arrived. */
  nudge(): void;
  /** A point of the window that something real happens at. */
  lookAt(x: number, y: number): void;
  /** Something it worked for is done. */
  celebrate(): void;
}

/**
 * A bot in person, on the edge of what stands under it, or in a row of a list. `running`: how many of its agents work, a drop
 * for each. A page has one that is `live`, and it moves only as its state, its drops or its person do something.
 */
export function Character({ kind, body, state, running = 0, live, sits, handle }: {
  kind: CharacterKind;
  /** The width of its body, in px. */
  body: number;
  state: Presence;
  running?: number;
  live?: boolean;
  /** It stands on the edge of what is under it (`Perch`). */
  sits?: boolean;
  handle?: Ref<CharacterHandle>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const damla = useRef<Damla>(undefined);
  const now = useRef(state);
  now.current = state;
  const shown = useRef(state);
  const goesOn = useRef(false);
  const side = Math.round(body * CANVAS);
  const edge = live ? side * HANGS : undefined;

  useLayoutEffect(() => {
    if (!live || !CAN_DRAW) return undefined;
    keepShaders();
    const mine = canvas.current!;
    const before = last.get(kind);
    if (before) {
      mine.width = mine.height = Math.round(side * window.devicePixelRatio);
      mine.getContext('2d')!.drawImage(before.picture, 0, 0, mine.width, mine.height);
    }
    const made = createDamla(mine, { kind, size: side, live: true, place: { ground: groundUnder(mine), edge: side * HANGS } });
    damla.current = made;
    // It begins as it was, and changes once it can move: else its face would jump.
    goesOn.current = Boolean(before && before.state !== now.current);
    if (goesOn.current) made.set(before!.state);
    const timer = window.setTimeout(() => {
      goesOn.current = false;
      made.set(now.current);
    }, MOVES_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      damla.current = undefined;
      made.destroy();
      last.set(kind, { picture: mine, state: goesOn.current ? before!.state : shown.current });
    };
  }, [kind, live, side]);
  useLayoutEffect(() => {
    if (!goesOn.current) damla.current?.set(state);
    shown.current = state;
  }, [state, kind, live, side]);
  useLayoutEffect(() => { damla.current?.setDrops(running); }, [running, kind, live, side]);
  useStillPicture(canvas, live ? undefined : { kind, state: state === 'working' ? 'here' : state, side, edge: sits ? side * HANGS : undefined });
  useEffect(() => (live ? onGround(() => damla.current?.setPlace({ ground: groundUnder(canvas.current!), edge: edge! })) : undefined), [live, edge]);
  useImperativeHandle(handle, () => ({
    nudge: () => damla.current?.nudge(),
    lookAt: (x, y) => damla.current?.lookAt(x, y),
    celebrate: () => {
      damla.current?.set('done');
      // It goes back to being here by itself, and then to what it does now.
      window.setTimeout(() => damla.current?.set(now.current), DONE_MS);
    }
  }), []);

  return <canvas ref={canvas} className="p-character" data-live={live || undefined} data-sits={sits || undefined} style={{ '--p-character': `${side}px`, '--p-body': `${body}px` } as CSSProperties} aria-hidden="true" />;
}

const DONE_MS = 1_800;
/** A document without a graphics engine, as in a test, shows its words alone. */
const CAN_DRAW = typeof OffscreenCanvas !== 'undefined';

/** How long one that comes needs until it can move. */
const MOVES_AFTER_MS = 50;

/** The last picture of each live one. The next one begins with it, in another size or on another page, so its place is never empty. */
const last = new Map<CharacterKind, { picture: HTMLCanvasElement | ImageBitmap; state: Presence }>();

/** Whether a character can be seen at once. A page waits for that, so that nothing stands there first without it. */
export function useCharacterReady(kind: CharacterId): boolean {
  const [known, setKnown] = useState<CharacterId>();
  const ready = kind === 'none' || !CAN_DRAW || last.has(kind) || known === kind;
  useEffect(() => {
    if (ready) return undefined;
    let current = true;
    keepShaders();
    const side = Math.round(FIRST_BODY * CANVAS);
    // What cannot be drawn holds up no page.
    void damlaStill(kind, 'here', side, window.devicePixelRatio, { ground: getComputedStyle(document.body).backgroundColor, edge: side * HANGS })
      .then((picture) => { if (!last.has(kind)) last.set(kind, { picture, state: 'here' }); }, () => undefined)
      .then(() => { if (current) setKnown(kind); });
    return () => { current = false; };
  }, [kind, ready]);
  return ready;
}
/** Large enough for the first page of a bot. */
const FIRST_BODY = 168;

let shaders: Damla | undefined;
/** The shaders go a few seconds after the last character, and cost a moment to make: one that nobody sees keeps them for as long as the window is open. */
function keepShaders(): void {
  shaders ??= createDamla(document.createElement('canvas'), { kind: 'main', size: 1, live: false });
}

/** One frame for a list, drawn once for all rows that show the same. */
function useStillPicture(canvas: { current: HTMLCanvasElement | null }, shown: { kind: CharacterKind; state: DamlaState; side: number; edge: number | undefined } | undefined): void {
  const { kind, state, side, edge } = shown ?? {};
  const [grounds, setGrounds] = useState(0);
  useEffect(() => (kind ? onGround(() => setGrounds((known) => known + 1)) : undefined), [kind]);
  // No list: a row that is chosen has another ground, and tells nobody but its own drawing.
  const ground = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!kind || !state || !side || !CAN_DRAW) return;
    keepShaders();
    const next = `${kind} ${state} ${side} ${groundUnder(canvas.current!)} ${grounds}`;
    if (next === ground.current) return;
    ground.current = next;
    const scale = Math.max(1, window.devicePixelRatio);
    void damlaStill(kind, state, side, scale, { ground: groundUnder(canvas.current!), ...(edge === undefined ? {} : { edge }) }).then((bitmap) => {
      const target = canvas.current;
      if (!target || ground.current !== next) return;
      target.width = bitmap.width;
      target.height = bitmap.height;
      target.getContext('2d')!.drawImage(bitmap, 0, 0);
    }, () => undefined);
  });
}

/** Calls when the mode or the theme gives every surface another color. */
function onGround(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'data-theme'] });
  return () => observer.disconnect();
}

const CLEAR = 'rgba(0, 0, 0, 0)';

/** What a perch stands on: the card under it, or the field, with what waits over the field. */
function surfaceUnder(perch: Element): HTMLElement | null {
  const under = perch.nextElementSibling;
  if (!(under instanceof HTMLElement)) return null;
  const field = under.querySelector<HTMLElement>(pieces('chat-field'));
  return field && getComputedStyle(under).backgroundColor !== CLEAR ? under : field ?? (under.firstElementChild as HTMLElement | null);
}

/** The color that is seen under a character: of the field or the card that it sits on, or of all layers behind its row. */
function groundUnder(canvas: HTMLElement): string {
  const perch = canvas.closest(pieces('perch'));
  const layers: string[] = [];
  for (let element: Element | null = (perch && surfaceUnder(perch)) ?? canvas.parentElement; element; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (color !== CLEAR) layers.push(color);
    if (!/^rgba|\/ /u.test(color)) break;
  }
  const paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  for (const color of layers.reverse()) {
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
  }
  const [red, green, blue] = paint.getImageData(0, 0, 1, 1).data;
  return `rgb(${red}, ${green}, ${blue})`;
}

/** Where a character stood: the point of the edge under it, how wide it was, and what it stood on. */
interface Stand { x: number; y: number; width: number; surface?: ExpandOrigin; at: number }

/** Where each one stood as its page went, for the page that comes in the same moment. */
const stood = new Map<string, Stand>();
const SAME_MOMENT_MS = 100;

const SLIDE: ExpandMotion = { duration: '--motion-slow', easing: '--ease-drawer' };
const RIDE: ExpandMotion = { duration: '--motion-ride', easing: '--ease-drawer' };

interface PerchProps {
  /** Who sits here: on another page it goes on from the place where it was. */
  id: string;
  /** Nothing where the person wants no character: its words stay. */
  kind?: CharacterKind | undefined;
  body: number;
  state: Presence;
  running?: number;
  /** One of several on its page: it is a picture there. */
  still?: boolean;
  /** Its name and what it does, for a screen reader. */
  label: string;
  /** Beside it, what the person has to know now, and the one step for it. */
  words?: ReactNode;
  step?: ReactNode;
  /** Its name as the heading of what it stands on, with the step at the end of the line. */
  title?: string;
  handle?: Ref<CharacterHandle> | undefined;
  /** The card that it sits on, which comes out of the edge below and goes back into it. One with another `key` is another card. */
  children?: ReactNode;
}
interface PerchState { card: ReactElement | undefined; leaves: ReactElement | undefined; /** The width of the body as it is drawn: the larger one while it moves between two sizes. */ drawn: number }

const keyOf = (card: ReactNode) => (isValidElement(card) ? card.key ?? 'card' : undefined);

/**
 * The upper edge of a field or a card, and the character on it. It belongs to the edge: whatever moves the edge carries it, in the
 * same frame. A class, because only `getSnapshotBeforeUpdate` sees where everything stood before the page changed.
 */
export class Perch extends Component<PerchProps, PerchState, Stand | null> {
  state: PerchState = { card: undefined, leaves: undefined, drawn: this.props.body };
  private readonly edge = createRef<HTMLDivElement>();
  private readonly seat = createRef<HTMLDivElement>();
  private readonly slot = createRef<HTMLDivElement>();
  private readonly gone = createRef<HTMLDivElement>();

  static getDerivedStateFromProps({ children }: PerchProps, known: PerchState): Partial<PerchState> | null {
    const card = isValidElement(children) ? children : undefined;
    if (card === known.card) return null;
    return { card, ...(card ? { leaves: undefined } : known.card ? { leaves: known.card } : {}) };
  }

  componentDidMount(): void {
    const from = stood.get(this.props.id);
    stood.delete(this.props.id);
    if (from && performance.now() - from.at < SAME_MOMENT_MS) this.carry(from);
  }

  getSnapshotBeforeUpdate(before: PerchProps): Stand | null {
    return before.body !== this.props.body || keyOf(before.children) !== keyOf(this.props.children) ? this.stand() : null;
  }

  componentDidUpdate(before: PerchProps, _state: PerchState, from: Stand | null): void {
    if (from) this.carry(from);
    else if (before.body !== this.props.body) this.setState({ drawn: this.props.body });
  }

  componentWillUnmount(): void {
    const stand = this.stand();
    if (stand) stood.set(this.props.id, stand);
  }

  private stand(): Stand | null {
    const seat = this.seat.current?.getBoundingClientRect();
    if (!seat) return null;
    const surface = surfaceUnder(this.edge.current!);
    return { x: seat.left + seat.width / 2, y: seat.bottom, width: seat.width, ...(surface ? { surface: captureExpandOrigin(surface) } : {}), at: performance.now() };
  }

  /** Everything that the edge holds goes from where it was to where it is, in one motion. */
  private carry(from: Stand): void {
    const edge = this.edge.current!;
    // It can turn around on its way.
    endMotion(edge);
    const to = this.stand();
    if (!to) return;
    const { body: size } = this.props;
    const [x, y, scale] = [from.x - to.x, from.y - to.y, from.width / to.width];
    // Between the first page and a field it goes far, and what it stands on changes with it. From one field to another only its size does.
    const far = Math.max(from.width, to.width) > LARGE && Math.abs(scale - 1) > 0.01;
    const motion = far ? RIDE : SLIDE;
    const surface = surfaceUnder(this.edge.current!);
    // A picture that is drawn small and shown large has no sharp edge.
    this.setState({ drawn: Math.max(size, Math.round(size * scale)) });
    // On a long way it comes past the words, which wait for it.
    if (far) edge.dataset.far = '';
    playRide(edge, { x, y, scale, origin: `${to.x - edge.getBoundingClientRect().left}px 100%` }, motion, { then: () => {
      delete edge.dataset.far;
      this.setState({ drawn: size, leaves: undefined });
    } });
    if (far) {
      if (surface && from.surface) playExpandMotion(surface, from.surface, { ...motion, scale: true });
      return;
    }
    if (this.slot.current) playRide(this.slot.current.firstElementChild as HTMLElement, { y }, motion);
    if (this.gone.current) playRide(this.gone.current.firstElementChild as HTMLElement, { y: -y }, motion, { away: true });
    // Who reads at the end stays there, and the words go with the edge. Who reads further up sees nothing move.
    const read = edge.closest(pieces('chat'))?.querySelector('[data-at-end="true"]')?.firstElementChild;
    if (read) playRide(read as HTMLElement, { y }, motion);
  }

  render(): ReactNode {
    const { kind, body: size, state, running = 0, still, label, title, words, step, handle } = this.props;
    const { card, leaves, drawn } = this.state;
    return <>
      <div ref={this.edge} className="p-perch" {...piece('perch')} data-empty={!kind && !words ? '' : undefined} data-large={size > LARGE || undefined} style={{ '--p-body': `${size}px`, '--p-drawn': drawn / size } as CSSProperties}>
        <Said>{label}</Said>
        <div ref={this.seat} className="p-perch__seat">{kind ? <div className="p-perch__body"><Character key={drawn} live={!still} sits kind={kind} body={drawn} state={state} running={running} {...(handle ? { handle } : {})} /></div> : null}</div>
        {title ? <div className="p-perch__words p-low" data-title=""><h2>{title}</h2>{step}</div> : words ? <div className="p-perch__words p-low" role="status"><span>{words}</span>{step}</div> : null}
      </div>
      {card ? <div ref={this.slot} className="p-perch__card">{card}</div> : null}
      {leaves ? <div ref={this.gone} className="p-perch__card" data-leaves="" inert aria-hidden="true">{leaves}</div> : null}
    </>;
  }
}

/** A card or a list with its character on it, for as long as the page stands. */
export function Sits({ children, ...perch }: Omit<PerchProps, 'children' | 'handle'> & { children: ReactNode }) {
  return <div className="p-sits"><Perch {...perch} />{children}</div>;
}

/** A state in words, once it lasts. */
function Said({ children }: { children: string }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSaid(children), SAID_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [children]);
  return <span {...unseen} role="status">{said}</span>;
}

const LOOKS: ReadonlyArray<{ value: CharacterId; label: string }> = [
  { value: 'main', label: 'Amber' }, { value: 'product', label: 'Violet' }, { value: 'factory', label: 'Pink' }, { value: 'reviewer', label: 'Turquoise' }, { value: 'triage', label: 'Green' }, { value: 'none', label: 'No character' }
];

/** Which look a bot has, all of them in view. */
export function CharacterChoice({ value, disabled, onChange }: { value: CharacterId; disabled?: boolean | undefined; onChange(value: CharacterId): void }) {
  const id = useId();
  const field = useContext(FieldTie);
  return (
    <div className="p-looks" role="radiogroup" aria-labelledby={field.name}>
      {LOOKS.map((look) => (
        <Tooltip key={look.value} label={look.label}>
          <label className="p-look">
            <input {...unseen} type="radio" name={id} checked={look.value === value} disabled={disabled} aria-label={look.label} onChange={() => onChange(look.value)} />
            {look.value === 'none' ? <span>None</span> : <Character kind={look.value} body={40} state="here" />}
          </label>
        </Tooltip>
      ))}
    </div>
  );
}
