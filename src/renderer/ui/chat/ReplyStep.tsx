import { useEffect, useState, type RefObject } from 'react';
import { Button } from '../../parts/Button';
import { Float } from '../../parts/Float';
import { keysName, keysPressed, type Keys } from '../../parts/shortcut';
import { Tooltip } from '../../parts/Tooltip';
import { chosenPart } from './chosenPart';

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
  const lines = part ? [...part.range.getClientRects()].filter((line) => line.width > 0 && line.height > 0) : [];
  const [first, last] = [lines[0], lines.at(-1)];
  if (!part || !view || !first || !last) return undefined;
  const room = view.getBoundingClientRect();
  const selection = window.getSelection()!;
  const upwards = selection.focusNode === part.range.startContainer && selection.focusOffset === part.range.startOffset;
  // In a row of a table another cell can reach further than the one where the selection ends.
  const over = Math.min(...lines.map((line) => line.top)) - STEP.gap - STEP.height;
  const under = Math.max(...lines.map((line) => line.bottom)) + STEP.gap;
  const fits = (top: number) => top >= room.top + STEP.gap && top + STEP.height <= room.bottom - STEP.gap;
  // On the side where the pointer is, or on the other one. Words that fill the view have neither in sight.
  const top = [upwards ? over : under, upwards ? under : over].find(fits);
  if (top === undefined) return undefined;
  const end = top === over ? first.left : last.right;
  const column = part.answer.getBoundingClientRect();
  const left = Math.max(column.left, Math.min(end - STEP.width / 2, column.right - STEP.width));
  const page = view.offsetParent?.getBoundingClientRect() ?? room;
  return { text: part.text, place: { left: left - page.left, top: top - page.top } };
}
