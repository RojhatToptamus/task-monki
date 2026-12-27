import type { Nodes, Table } from 'mdast';

export interface TableColumn {
  /** Its share of the table, in percent. The page gives it more where its longest word needs more. */
  width: number;
  align: 'left' | 'center' | 'right' | undefined;
}

/** So many letters fit beside each other in the column that people read. */
const ROOM = 100;
/** The space after a cell, in letters. */
const GAP = 3;
/** A word that is longer, such as a path, may break. */
export const LONG_WORD = 22;
/** A word alone can be this much wider than as many letters of a text, and code is. */
const WIDE = 1.2;
/** Room for a number that gets one more digit. */
const SMALLEST = 3;

const NUMBER = /^(?:[-–—]|n\/a|[~≈<>≤≥±+−-]*\s?[$€£]?\d[\d.,:]*\s?(?:%|[x×]|[µnm]?s|min|h|[kmgt]?i?b|[km]|px)?)$/iu;

/**
 * How wide each column of a table is and where its cells stand, from the words in it. While rows are still written, only the
 * whole ones count, and only as their number doubles, so the columns of a table that grows soon stand still.
 */
export function tableColumns(table: Table, written = false): readonly TableColumn[] {
  const [head = [], ...rows] = table.children.map((row) => row.children.map(wordsOf));
  const whole = [head, ...written ? rows.slice(0, -1) : rows];
  const counted = written ? whole.slice(0, 1 + 2 ** Math.floor(Math.log2(whole.length - 1))) : whole;
  const sizes = head.map((_, at) => {
    const words = counted.flatMap((row) => (row[at] ?? '').split(/\s+/u).map((word) => word.length));
    const word = WIDE * Math.min(LONG_WORD, Math.max(SMALLEST, ...words));
    return { word: word + GAP, line: Math.max(word, ...counted.map((row) => row[at]?.length ?? 0)) + GAP };
  });
  const widths = sharedRoom(sizes);
  const total = sum(widths);
  return widths.map((width, at) => ({
    width: Math.round((width / total) * 1_000) / 10,
    // Numbers stand under each other by their last digit. The first row says what a column holds.
    align: table.align?.[at] ?? (at > 0 && NUMBER.test(rows[0]?.[at] ?? '') ? 'right' : undefined)
  }));
}

/** Every column has room for its longest word. The rest goes to those with more to say, the longer the more, and to none more than its longest line. */
function sharedRoom(sizes: ReadonlyArray<{ word: number; line: number }>): number[] {
  const widths = sizes.map(({ word }) => word);
  let rest = ROOM - sum(widths);
  while (rest > 0.1) {
    const open = sizes.flatMap(({ line }, at) => (widths[at]! < line ? [{ at, line, weight: Math.sqrt(line) }] : []));
    if (!open.length) break;
    const part = rest / sum(open.map(({ weight }) => weight));
    for (const { at, line, weight } of open) {
      const more = Math.min(line - widths[at]!, part * weight);
      widths[at]! += more;
      rest -= more;
    }
  }
  return widths;
}

const sum = (numbers: readonly number[]) => numbers.reduce((total, number) => total + number, 0);

function wordsOf(node: Nodes): string {
  if ('value' in node) return node.value;
  return 'children' in node ? node.children.map(wordsOf).join('') : 'alt' in node ? node.alt ?? '' : '';
}
