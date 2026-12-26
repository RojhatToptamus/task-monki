/**
 * The working mark, a small pile of tiles with one free place. It is a score: which tile moves, when
 * and where to. The score becomes keyframes for the browser, which runs them off the main thread.
 *
 * Thinking, reading and running are one movement at three tempos, so a change of step never starts
 * it again. Writing unfolds the pile from one tile and folds it home. The light in the words beside
 * the mark runs on the same clock: it leaves when a tile lands beside them.
 */
export type WorkingMarkState = 'thinking' | 'reading' | 'running' | 'writing' | 'waiting' | 'done';

export const MARK_BOX = 18;
const TILE = 5.2;
const TILE_RADIUS = 1.75;
const SOFT = 'cubic-bezier(0.5, 0, 0.08, 1)';
const HEAVY = 'cubic-bezier(0.62, 0, 0.12, 1)';
/** A tile at rest has half its ink; one that moved keeps more for a moment, so the eye sees its way. */
const REST_INK = 0.5;
const FADE_MS = 1_300;
const REST_SCALE = 0.92;

export const MARK_TEMPO: Partial<Record<WorkingMarkState, number>> = { thinking: 0.85, reading: 1, running: 1.3 };
export type MarkMovement = 'flow' | 'write';

interface Tile { x: number; y: number; opacity: number }
interface Move {
  tile: number;
  at: number;
  ms: number;
  x: number;
  y: number;
  ease?: string;
  /** The tile appears (1) or leaves (0) with this move. */
  opacity?: 0 | 1;
  /** Appears only after this part of the move. */
  late?: number;
}

export interface MarkScore {
  ms: number;
  /** Where each tile starts. */
  tiles: readonly Tile[];
  /** When the light leaves the mark into the words. */
  light: readonly number[];
  keyframes: ReadonlyArray<{ translate: Keyframe[]; scale: Keyframe[]; opacity: Keyframe[] }>;
}

const place = (tile: { x: number; y: number }) => `${tile.x.toFixed(3)}px ${tile.y.toFixed(3)}px`;

function compose(tiles: readonly Tile[], moves: readonly Move[], ms: number, light: readonly number[]): MarkScore {
  const keyframes = tiles.map((tile, index) => {
    const own = moves.filter((move) => move.tile === index).sort((left, right) => left.at - right.at);
    let from = { x: tile.x, y: tile.y };
    const translate: Keyframe[] = [{ offset: 0, translate: place(from) }];
    for (const move of own) {
      const to = { x: move.x, y: move.y };
      translate.push(
        { offset: Math.min(1, move.at / ms), translate: place(from), easing: move.ease ?? SOFT },
        { offset: Math.min(1, (move.at + move.ms) / ms), translate: place(to) }
      );
      from = to;
    }
    translate.push({ offset: 1, translate: place(from) });
    const steps = Math.round(ms / 80);
    const opacity: Keyframe[] = [];
    const scale: Keyframe[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const time = (step / steps) * ms;
      let life = 0;
      let present = tile.opacity;
      for (const move of own) {
        if (time < move.at) continue;
        const up = Math.min(1, (time - move.at) / (move.ms * 0.35));
        const down = Math.min(1, Math.max(0, (time - move.at - move.ms * 0.7) / FADE_MS));
        life = Math.max(life, up * up * (3 - 2 * up) * (1 - down) ** 2);
        if (move.opacity !== undefined) {
          const part = Math.min(1, Math.max(0, (time - move.at) / move.ms - (move.opacity ? move.late ?? 0 : 0)) / 0.45);
          present = move.opacity ? part : 1 - part;
        }
      }
      opacity.push({ offset: step / steps, opacity: Number(((REST_INK + (1 - REST_INK) * life) * present).toFixed(3)) });
      scale.push({ offset: step / steps, scale: Number(((REST_SCALE + (1 - REST_SCALE) * life) * (0.6 + 0.4 * present)).toFixed(3)) });
    }
    return { translate, scale, opacity };
  });
  return { ms, tiles, light, keyframes };
}

/** One over two over three, in the middle of the box. */
const SLOTS = (() => {
  const across = 6.1;
  const down = 5.75;
  const raw = [[across, 0], [across / 2, down], [across * 1.5, down], [0, 2 * down], [across, 2 * down], [2 * across, 2 * down]] as const;
  const shift = (axis: 0 | 1) => MARK_BOX / 2 - (Math.min(...raw.map((slot) => slot[axis])) + Math.max(...raw.map((slot) => slot[axis]))) / 2;
  return raw.map(([x, y]) => ({ x: x + shift(0), y: y + shift(1) - 0.6 }));
})();
/** The place that is free at rest: the last of the lowest row, beside the words. */
const FREE = 5;

/** One tile comes down the slope beside the words, the others follow into the places it opened, and all flows back. */
function flow(): MarkScore {
  const phrases = [
    { at: 150, go: [2, 0, 1], light: true }, { at: 1_650, go: [3, 4, 5] }, { at: 3_150, go: [4, 3, 1, 0], light: true },
    { at: 4_800, go: [2, 5] }, { at: 5_900, go: [2, 1, 4], light: true }, { at: 7_150, go: [5] }
  ];
  const step = 720;
  const taken = SLOTS.map((_slot, slot) => slot).filter((slot) => slot !== FREE);
  const tileAt = new Map(taken.map((slot, tile) => [slot, tile]));
  let free = FREE;
  const moves: Move[] = [];
  for (const phrase of phrases) {
    phrase.go.forEach((slot, order) => {
      const tile = tileAt.get(slot)!;
      moves.push({ tile, at: phrase.at + order * 190, ms: step, ...SLOTS[free]! });
      tileAt.delete(slot);
      tileAt.set(free, tile);
      free = slot;
    });
  }
  const tiles = [...taken.map((slot) => ({ ...SLOTS[slot]!, opacity: 1 })), { ...SLOTS[FREE]!, opacity: 0 }];
  return compose(tiles, moves, 8_200, phrases.filter((phrase) => phrase.light).map((phrase) => phrase.at + step * 0.45));
}

/** Each row slides out from under the one above it, rests, and goes home again. The pile is never empty. */
function write(): MarkScore {
  const above = [0, 0, 0, 1, 1, 2];
  const out = [0, 150, 300, 760, 910, 1_060];
  const home = [0, 3_960, 3_840, 3_360, 3_240, 3_120];
  const moves = SLOTS.flatMap((slot, tile): Move[] => tile === 0
    ? [{ tile, at: 60, ms: 300, ...slot }, { tile, at: 4_060, ms: 300, ...slot }]
    : [
      { tile, at: out[tile]!, ms: 760, ...slot, opacity: 1, late: 0.2 },
      { tile, at: home[tile]!, ms: 620, ...SLOTS[above[tile]!]!, opacity: 0, ease: HEAVY }
    ]);
  return compose(SLOTS.map((slot, tile) => (tile === 0 ? { ...slot, opacity: 1 } : { ...SLOTS[above[tile]!]!, opacity: 0 })), moves, 5_000, [1_390]);
}

let scores: Record<MarkMovement, MarkScore> | undefined;

export function markScore(movement: MarkMovement): MarkScore {
  scores ??= { flow: flow(), write: write() };
  return scores[movement];
}

export function markMovement(state: WorkingMarkState): MarkMovement | undefined {
  return MARK_TEMPO[state] ? 'flow' : state === 'writing' ? 'write' : undefined;
}

/** The tile with full ink in each still pose, so the states differ without motion. */
const LIT: Partial<Record<WorkingMarkState, number>> = { thinking: 0, reading: 1, running: 2, writing: 4 };

/** The pose of a state that stands still: always for waiting and done, and for every state with reduced motion. */
export function markPose(state: WorkingMarkState): ReadonlyArray<Tile & { scale: number }> {
  return SLOTS.map((slot, tile) => {
    const missing = tile === FREE && state !== 'done';
    const opacity = missing ? 0 : state === 'waiting' || state === 'done' || LIT[state] === tile ? 1 : state === 'writing' ? 0.75 : REST_INK;
    return { ...slot, opacity, scale: missing ? 0.6 : 1 };
  });
}

/**
 * Which tile takes which part of the next score. All tiles are alike, so each takes the nearest part
 * and none crosses the pile.
 */
export function castTiles(from: readonly Tile[], to: readonly Tile[]): number[] {
  const part = to.map((_tile, index) => index);
  const cost = (tile: number, role: number) => Math.hypot(from[tile]!.x - to[role]!.x, from[tile]!.y - to[role]!.y) +
    ((from[tile]!.opacity < 0.05) !== (to[role]!.opacity < 0.05) ? 6 : 0);
  for (let round = 0, changed = true; changed && round < 12; round += 1) {
    changed = false;
    for (let a = 0; a < part.length; a += 1) {
      for (let b = a + 1; b < part.length; b += 1) {
        if (cost(a, part[b]!) + cost(b, part[a]!) < cost(a, part[a]!) + cost(b, part[b]!) - 0.01) {
          [part[a], part[b]] = [part[b]!, part[a]!];
          changed = true;
        }
      }
    }
  }
  return part;
}

export const MARK_TILE = { size: TILE, radius: TILE_RADIUS, count: SLOTS.length, ease: SOFT };
