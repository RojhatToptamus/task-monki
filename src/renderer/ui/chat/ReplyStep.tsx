import { useEffect, useState, type RefObject } from 'react';
import { Button } from '../../parts/Button';
import { Float } from '../../parts/Float';
import { pieces } from '../../parts/piece';
import { keysName, keysPressed, type Keys } from '../../parts/shortcut';
import { Tooltip } from '../../parts/Tooltip';
import { chosenPart, linesOf } from './chosenPart';

const REPLY_KEYS: Keys = { code: 'Digit9', name: '9', shift: true };
export const REPLY_SHORTCUT = keysName(REPLY_KEYS);

/** The size of the step with its ground, and how far it stands from the words. */
const STEP = { width: 64, height: 32, gap: 8 };

interface Shown {
  text: string;
  place: { left: number; top: number };
}

/**
 * The one step beside words that a person selected in an answer: it takes them into the message as a quote. It comes once the
 * press ends, on the side of the words where the pointer is, and goes with the selection.
 */
export function ReplyStep({ scroller, onReply }: { scroller: RefObject<HTMLElement | null>; onReply(text: string): void }) {
  const [shown, setShown] = useState<Shown>();
  useEffect(() => {
    let frame = 0;
    let pressed = false;
    // Once a frame, however many events tell of the same change.
    const look = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setShown(pressed ? undefined : read(scroller.current)));
    };
    const down = () => { pressed = true; };
    const up = () => {
      pressed = false;
      look();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!keysPressed(event, REPLY_KEYS)) return;
      const part = chosenPart(scroller.current);
      if (!part) return;
      event.preventDefault();
      onReply(part.text);
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    document.addEventListener('selectionchange', look);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', look, true);
    window.addEventListener('resize', look);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      document.removeEventListener('selectionchange', look);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', look, true);
      window.removeEventListener('resize', look);
    };
  }, [scroller, onReply]);
  return shown ? (
    <Float at="words" label="Selected words" place={shown.place}>
      <Tooltip label="Quote it in your message" shortcut={REPLY_SHORTCUT}><Button onPress={() => {
        setShown(undefined);
        onReply(shown.text);
      }}>Reply</Button></Tooltip>
    </Float>
  ) : null;
}

function read(view: HTMLElement | null): Shown | undefined {
  const part = chosenPart(view);
  const lines = part ? linesOf(part.range) : [];
  const [first, last] = [lines[0], lines.at(-1)];
  if (!part || !view || !first || !last) return undefined;
  const room = view.getBoundingClientRect();
  const selection = window.getSelection()!;
  const upwards = selection.focusNode === part.range.startContainer && selection.focusOffset === part.range.startOffset;
  const over = [first.top, Math.min(...lines.map((line) => line.top))].map((edge) => ({ top: edge - STEP.gap - STEP.height, end: first.left }));
  const under = [last.bottom, Math.max(...lines.map((line) => line.bottom))].map((edge) => ({ top: edge + STEP.gap, end: last.right }));
  const column = part.answer.getBoundingClientRect();
  // The way back to the end stands at the foot of the view while its end is out of sight.
  const back = view.dataset.atEnd === 'false' ? view.parentElement?.querySelector(pieces('chat-end'))?.getBoundingClientRect() : undefined;
  const leftOf = ({ top, end }: { top: number; end: number }) => {
    const left = Math.max(column.left, Math.min(end - STEP.width / 2, column.right - STEP.width));
    if (!back || !meets(back, left, top, STEP.gap)) return left;
    return end < (back.left + back.right) / 2 ? back.left - STEP.gap - STEP.width : back.right + STEP.gap;
  };
  // On the side where the pointer is, or on the other one, and next to the line where the selection ends. In a row of a table
  // another cell can reach further than that line. Words that fill the view leave no place.
  const place = (upwards ? [...over, ...under] : [...under, ...over]).map((spot) => ({ left: leftOf(spot), top: spot.top }))
    .find(({ left, top }) => top >= room.top && top + STEP.height <= room.bottom && !lines.some((line) => meets(line, left, top)));
  if (!place) return undefined;
  const page = view.offsetParent?.getBoundingClientRect() ?? room;
  return { text: part.text, place: { left: place.left - page.left, top: place.top - page.top } };
}

/** Whether the step at this place would lie on a box, or nearer to it than `apart`. */
const meets = (box: DOMRect, left: number, top: number, apart = 0) =>
  left < box.right + apart && left + STEP.width > box.left - apart && top < box.bottom + apart && top + STEP.height > box.top - apart;
