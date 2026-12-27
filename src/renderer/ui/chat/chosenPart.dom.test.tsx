import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Bubble } from '../../parts/Bubble';
import { Prose } from '../../parts/Prose';
import { quotedAnswer } from '../../model/sideQuestions';
import { chosenPart, linesOf } from './chosenPart';

const ANSWER = [
  'The total rounds **each line**, so `cart.ts` can lose a cent.', '', '| Way | Risk | Lines |', '|---|---|--:|', '| Round once | Totals can differ. | 4 |', '| Whole cents | Every caller changes | 140 |', '',
  '1. Read the lines.', '2. Sum whole cents.', '   - not floats', '3. Divide once.', '', '```ts', 'const cents = sum(lines);', 'return cents / 100;', '```', '', 'Nothing was changed.'
].join('\n');

/** Selects from the first place of `from` to the end of `to`, as a pointer does, and reads the part. */
function chosen(ui: React.ReactElement, from: string, to = from): string | undefined {
  const { container } = render(<div>{ui}</div>);
  const texts: Text[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  const start = texts.find((text) => text.data.includes(from))!;
  const end = texts.slice(texts.indexOf(start)).find((text) => text.data.includes(to))!;
  window.getSelection()!.setBaseAndExtent(start, start.data.indexOf(from), end, end.data.indexOf(to) + to.length);
  return chosenPart(container)?.text;
}
const answer = (from: string, to?: string) => chosen(<Prose text={ANSWER} />, from, to);

describe('a part of an answer that a person selected', () => {
  it('is its words where it is one sentence, one cell or one item', () => {
    expect(answer('rounds', 'cart.ts')).toBe('rounds each line, so cart.ts');
    expect(answer('Every caller changes')).toBe('Every caller changes');
    expect(answer('Sum whole cents.')).toBe('Sum whole cents.');
  });

  it('names a row of a table by its first cell', () => {
    expect(answer('Whole cents', '140')).toBe('Whole cents: Every caller changes; 140');
    expect(answer('Round once', '140')).toBe('- Round once: Totals can differ; 4\n- Whole cents: Every caller changes; 140');
  });

  it('keeps the numbers and the steps of a list', () => {
    expect(answer('Sum whole', 'Divide once.')).toBe('2. Sum whole cents.\n   - not floats\n3. Divide once.');
  });

  it('keeps code as code, in one line or in several', () => {
    expect(answer('sum(lines)')).toBe('`sum(lines)`');
    expect(answer('const', '100;')).toBe('```\nconst cents = sum(lines);\nreturn cents / 100;\n```');
    expect(chosen(<Prose text={'```ts\nfirst();\n\nsecond();\n```'} />, 'first', 'second();')).toBe('```\nfirst();\n\nsecond();\n```');
    expect(answer('return cents', 'Nothing was')).toBe('`return cents / 100;`\n\nNothing was');
  });

  it('is not cut in silence: a very long one ends with the sign of a cut', () => {
    const long = chosen(<Prose text={`First ${'word '.repeat(1_500)}last`} />, 'First', 'last')!;
    expect(long.length).toBeGreaterThan(7_000);
    expect(quotedAnswer(long).trimEnd().endsWith('…')).toBe(true);
  });
});

describe('the lines of a selection', () => {
  it('are those of its words: a selection over cells also names the whole cells, with their empty room', () => {
    const box = (height: number) => ({ width: 40, height }) as DOMRect;
    // As a browser does it: a range over several elements answers with these as well.
    Range.prototype.getClientRects = vi.fn(function (this: Range) { return (this.startContainer === this.endContainer ? [box(16)] : [box(16), box(117)]) as unknown as DOMRectList; });
    answer('Round once', 'Totals can differ.');
    expect(linesOf(window.getSelection()!.getRangeAt(0)).map(({ height }) => height)).toEqual([16, 16]);
  });
});

describe('a selection that is no part of one answer', () => {
  it('is nothing, rather than half a quote', () => {
    const two = <><Prose text="The first answer." /><Prose text="The second answer." /></>;
    expect(chosen(two, 'first', 'second')).toBeUndefined();
    expect(chosen(<><Bubble>Round it once.</Bubble><Prose text="It is rounded." /></>, 'once', 'rounded')).toBeUndefined();
    // What the person quoted in their own message is drawn as an answer is.
    expect(chosen(<Bubble>{'> It is rounded.\n\nSince when?'}</Bubble>, 'It is')).toBeUndefined();
  });

  it('holds the last paragraph also where a triple click ends in what stands after it', () => {
    const { container } = render(<div><main><Prose text="It is rounded." /></main><footer>Copy</footer></div>);
    window.getSelection()!.setBaseAndExtent(container.querySelector('p')!.firstChild!, 0, container.querySelector('footer')!, 0);
    // The end can also lie outside the thread, where a pull went past its last line.
    expect(chosenPart(container.querySelector('main'))?.text).toBe('It is rounded.');
    expect(chosenPart(container.querySelector('footer'))).toBeUndefined();
  });
});
