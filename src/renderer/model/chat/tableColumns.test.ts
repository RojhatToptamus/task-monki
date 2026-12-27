import type { Table } from 'mdast';
import { describe, expect, it } from 'vitest';
import { proseReader } from './proseBlocks';
import { tableColumns } from './tableColumns';

const table = (...rows: string[]) => {
  const [head, ...body] = rows;
  return proseReader()([head, head!.replace(/[^|]+/gu, '---'), ...body].join('\n')).blocks[0]!.node as Table;
};
const widths = (read: Table, written?: boolean) => tableColumns(read, written).map(({ width }) => width);

describe('the columns of a table in an answer', () => {
  const WAYS = [
    '| Way | What changes | Risk | Effort |',
    '| Round once at the end | Sum the raw amounts of all lines, then round the total once | Totals can differ by a cent from receipts, and the noise stays | S |',
    '| Whole cents | Every price goes in and out as a whole number of cents | Every caller changes | M |'
  ];

  it('gives long cells several lines, so every column is in view', () => {
    const columns = tableColumns(table(...WAYS));
    const [way, changes, risk, effort] = columns.map(({ width }) => width);
    expect(effort).toBeLessThan(way!);
    expect(way).toBeLessThan(Math.min(changes!, risk!));
    expect(columns.reduce((sum, { width }) => sum + width, 0)).toBeCloseTo(100, 0);
  });

  it('have room for a word with a hyphen, which the page could break', () => {
    const [way] = widths(table('| Way | What changes | Risk | Effort | Lines |',
      '| Half-down | A helper rounds halves toward zero in the total of the cart | Refunds and charges round in different ways than before | Small | ~12 |'));
    // It is 64 wide and has 16 after it, in a table of 640.
    expect(way! * 6.4).toBeGreaterThanOrEqual(80);
  });

  it('stand still while a row is written, and move only as the number of rows doubles', () => {
    const rows = Array.from({ length: 12 }, (_, at) => `| ${at + 1} | Step ${'x '.repeat(at)} | ${at * 7} ms |`);
    const seen: string[] = [];
    for (let count = 1; count <= rows.length; count += 1) {
      const whole = rows.slice(0, count);
      const half = [...whole.slice(0, -1), whole.at(-1)!.slice(0, 12)];
      expect(widths(table('| # | Step | Time |', ...half), true)).toEqual(widths(table('| # | Step | Time |', ...whole), true));
      seen.push(String(widths(table('| # | Step | Time |', ...whole), true)));
    }
    expect(new Set(seen).size).toBeLessThanOrEqual(5);
  });

  it('put numbers under each other by their last digit, and words at their start', () => {
    const aligns = (...rows: string[]) => tableColumns(table(...rows)).map(({ align }) => align);
    expect(aligns('| File | Lines | Share |', '| a.ts | 1,204 | ~12 % |')).toEqual([undefined, 'right', 'right']);
    expect(aligns('| Way | Risk |', '| Cents | Every caller changes |')).toEqual([undefined, undefined]);
    expect(aligns('| # | Step |', '| 1 | 2 files read |')).toEqual([undefined, undefined]);
  });
});
