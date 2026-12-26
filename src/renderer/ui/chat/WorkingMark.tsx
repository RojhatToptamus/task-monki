import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { castTiles, markMovement, markPose, markScore, MARK_TEMPO, MARK_TILE, type MarkMovement, type WorkingMarkState } from '../../model/chat/workingMark';
import { prefersReducedMotion } from '../expandMotion';

/** From one state's pose into the next one's score. */
const LEAD_MS = 520;
const LIGHT_MS = 1_150;
const LIGHT_WIDTH = 84;

/**
 * The mark that shows that an agent works (DESIGN.md §12). `words`: the text beside it that carries
 * its light. It stops out of sight, and stands still where the person asked for less motion.
 */
export function WorkingMark({ state, words }: { state: WorkingMarkState; words?: RefObject<HTMLElement | null> }) {
  const root = useRef<HTMLSpanElement>(null);
  const engine = useRef<MarkEngine>(undefined);
  useLayoutEffect(() => {
    if (!root.current || typeof root.current.animate !== 'function') return undefined;
    const created = new MarkEngine(root.current, words?.current ?? undefined);
    engine.current = created;
    return () => {
      created.dispose();
      engine.current = undefined;
    };
  }, [words]);
  useEffect(() => { engine.current?.set(state); }, [state]);
  const pose = markPose(state);
  return (
    <span ref={root} className="tm-mark" data-state={state} aria-hidden="true">
      {pose.map((tile, index) => (
        <i key={index} style={{ top: -MARK_TILE.size / 2, left: -MARK_TILE.size / 2, width: MARK_TILE.size, height: MARK_TILE.size, borderRadius: MARK_TILE.radius, translate: `${tile.x}px ${tile.y}px`, scale: String(tile.scale), opacity: tile.opacity }} />
      ))}
    </span>
  );
}

class MarkEngine {
  private readonly tiles: HTMLElement[];
  private running: Animation[] = [];
  private movement?: MarkMovement;
  private state?: WorkingMarkState;
  private seen = true;
  private readonly sight?: IntersectionObserver;

  constructor(root: HTMLElement, private readonly words: HTMLElement | undefined) {
    this.tiles = [...root.children] as HTMLElement[];
    if (typeof IntersectionObserver !== 'undefined') {
      this.sight = new IntersectionObserver(([entry]) => {
        this.seen = entry?.isIntersecting ?? true;
        this.apply();
      });
      this.sight.observe(root);
    }
  }

  set(state: WorkingMarkState): void {
    if (state === this.state) return;
    const first = this.state === undefined;
    this.state = state;
    const still = prefersReducedMotion();
    const movement = still ? undefined : markMovement(state);
    const rate = MARK_TEMPO[state] ?? 1;
    if (movement && movement === this.movement) {
      for (const animation of this.running) animation.updatePlaybackRate(rate);
      return;
    }
    const from = this.tiles.map(poseOf);
    this.stop();
    this.movement = movement;
    this.words?.classList.toggle('tm-lit', Boolean(movement));
    const score = movement ? markScore(movement) : undefined;
    const to = score ? score.tiles : markPose(state);
    const part = first ? to.map((_tile, index) => index) : castTiles(from, to);
    const lead = first || still ? 0 : LEAD_MS;
    this.tiles.forEach((tile, index) => {
      const target = to[part[index]!]!;
      const frames = score?.keyframes[part[index]!];
      const start = frames
        ? { translate: String(frames.translate[0]!.translate), scale: String(frames.scale[0]!.scale), opacity: String(frames.opacity[0]!.opacity) }
        : { translate: `${target.x}px ${target.y}px`, scale: String('scale' in target ? target.scale : 1), opacity: String(target.opacity) };
      Object.assign(tile.style, start);
      if (lead) {
        const was = from[index]!;
        this.running.push(tile.animate([{ translate: `${was.x}px ${was.y}px`, scale: was.scale, opacity: String(was.opacity) }, start],
          { duration: lead, easing: MARK_TILE.ease, fill: 'backwards' }));
      }
      if (frames && score) {
        for (const keyframes of [frames.translate, frames.scale, frames.opacity]) {
          this.running.push(tile.animate(keyframes, { duration: score.ms, iterations: Infinity, delay: lead }));
        }
      }
    });
    if (score && this.words) this.running.push(this.words.animate(lightFrames(score.ms, score.light), { duration: score.ms, iterations: Infinity, delay: lead }));
    for (const animation of this.running) animation.updatePlaybackRate(rate);
    this.apply();
  }

  dispose(): void {
    this.sight?.disconnect();
    this.stop();
    this.words?.classList.remove('tm-lit');
  }

  private stop(): void {
    for (const animation of this.running) animation.cancel();
    this.running = [];
  }

  private apply(): void {
    for (const animation of this.running) {
      if (this.seen) animation.play();
      else animation.pause();
    }
  }
}

function poseOf(tile: HTMLElement): { x: number; y: number; scale: string; opacity: number } {
  const style = getComputedStyle(tile);
  const [x, y] = style.translate.split(' ').map(Number.parseFloat);
  return { x: x || 0, y: y || 0, scale: style.scale, opacity: Number(style.opacity) };
}

function lightFrames(ms: number, light: readonly number[]): Keyframe[] {
  const off = `-${LIGHT_WIDTH}px 0`;
  const past = `calc(100% + ${LIGHT_WIDTH}px) 0`;
  const frames: Keyframe[] = [{ offset: 0, backgroundPosition: off }];
  for (const at of light) {
    const end = Math.min(1, (at + LIGHT_MS) / ms);
    frames.push({ offset: at / ms, backgroundPosition: off, easing: 'cubic-bezier(0.35, 0, 0.45, 1)' }, { offset: end, backgroundPosition: past }, { offset: end, backgroundPosition: off });
  }
  return [...frames, { offset: 1, backgroundPosition: off }];
}
