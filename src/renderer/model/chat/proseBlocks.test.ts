import type { Nodes } from 'mdast';
import { describe, expect, it } from 'vitest';
import { proseReader } from './proseBlocks';

/** A tree as one line: what a reader sees, with its kind where that is not plain words. */
function shape(node: Nodes): string {
  const inside = 'children' in node ? node.children.map(shape).join(node.type === 'table' || node.type === 'tableRow' || node.type === 'list' ? ', ' : '') : 'value' in node ? node.value : '';
  return node.type === 'text' || node.type === 'paragraph' || node.type === 'tableCell' ? inside : `${node.type}<${inside}>`;
}
const written = (text: string, unfinished = true) => proseReader()(text, unfinished).blocks.map(({ node }) => shape(node)).join(' / ');

describe('words whose end is still written', () => {
  it.each([
    ['a **bold', 'a strong<bold>'],
    ['a **bold*', 'a strong<bold>'],
    ['a **', 'a'],
    ['a *b **c', 'a emphasis<b strong<c>>'],
    ['run `npm te', 'run inlineCode<npm te>'],
    ['**use `npm', 'strong<use inlineCode<npm>>'],
    ['- one\n- **two', 'list<listItem<one>, listItem<strong<two>>>'],
    ['> **said', 'blockquote<strong<said>>'],
    ['x\n\n## The **head', 'x / heading<The strong<head>>']
  ])('close an open mark: %j', (text, shown) => expect(written(text)).toBe(shown));

  it.each([['see [the docs'], ['see [the docs]'], ['see [the docs](https://exam'], ['see ![the docs](https://exam']])('show an open link as its words, with no address that is not whole: %j', (text) => {
    expect(written(text)).toBe('see the docs');
  });

  it.each([
    ['Steps:\n-', 'Steps:'],
    ['Steps:\n--', 'Steps:'],
    ['Steps:\n\n1', 'Steps:'],
    ['- one\n- [ ', 'list<listItem<one>>'],
    ['x\n\n#', 'x'],
    ['x\n``', 'x'],
    ['x\n\n```t', 'x'],
    ['```ts\nrun();\n``', 'code<run();>'],
    ['x\n\n| Way | Ri', 'x'],
    ['x\n\n| Way | Risk |\n', 'x / table<tableRow<Way, Risk>>'],
    ['x\n\n| Way | Risk |\n|--', 'x / table<tableRow<Way, Risk>>'],
    ['| Way | Risk |\n|---|---|\n| one | **lo', 'table<tableRow<Way, Risk>, tableRow<one, strong<lo>>>']
  ])('hold back a line that can still become several things: %j', (text, shown) => expect(written(text)).toBe(shown));

  it.each([['glob src/**/*.ts now'], ['a[0'], ['snake_case and 2 * 3'], ['about ~20 ms'], ['costs \\*5']])('leave signs alone that open nothing: %j', (text) => {
    expect(written(text)).toBe(text.replace('\\', ''));
  });

  it('read as they were written once they are whole', () => {
    expect(written('a **b', false)).toBe('a **b');
    expect(written('Steps:\n-', false)).toBe('heading<Steps:>');
  });
});

const ANSWER = [
  'I took **one pass** over `total`:', '', '1. Read the lines.', '2. Sum *whole* cents.', '   - not floats', '', '   It stays exact.', '', '3. Divide **once**.', '',
  '| Way | Risk |', '|---|--:|', '| Round `once` | **low** |', '| Cents | [high](https://example.com/a) |', '', 'After it', '- one', '- [x] two', '', '```ts', 'const a = `x`;', '```', '', '---', '', '## End', '', '> As *said*.'
].join('\n');

describe('an answer that grows', () => {
  const prefixes = Array.from({ length: ANSWER.length }, (_, at) => ANSWER.slice(0, at + 1));

  it('reads at every length as if it were read whole', () => {
    const read = proseReader();
    for (const text of prefixes) expect(read(text).blocks).toMatchObject(proseReader()(text).blocks.map(({ start, source, node }) => ({ start, source, node: { type: node.type } })));
  });

  it('never turns a block that stands into another kind, and never shows a mark', () => {
    const read = proseReader();
    const kinds = new Map<number, string>();
    for (const text of prefixes) for (const { start, node } of read(text, true).blocks) {
      expect(kinds.get(start) ?? node.type, JSON.stringify(text.slice(-20))).toBe(node.type);
      kinds.set(start, node.type);
      if (node.type !== 'code') expect(shape(node)).not.toMatch(/\*|`|\]\(|\|/u);
    }
  });

  it('gives an address that comes late to the words before it', () => {
    const read = proseReader();
    read('See [the docs][1].\n\nMore.\n\nLast.');
    expect(read('See [the docs][1].\n\nMore.\n\nLast.\n\n[1]: https://example.com').blocks.map(({ node }) => shape(node))[0]).toBe('See linkReference<the docs>.');
  });
});
