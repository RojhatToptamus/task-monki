import { expect, it } from 'vitest';
import { textMatches } from './textMatches';

const words = (parts: string[], query: string) => textMatches(parts, query).map(({ start, end }) => (start.part === end.part
  ? parts[start.part]!.slice(start.offset, end.offset)
  : [parts[start.part]!.slice(start.offset), ...parts.slice(start.part + 1, end.part), parts[end.part]!.slice(0, end.offset)].join('|')));

it('finds words across the pieces of a line, whatever their case, and each place once', () => {
  expect(words(['Round the total, then ', 'round', ' the tax.'], 'ROUND')).toEqual(['Round', 'round']);
  expect(words(['src/', 'total', '.ts'], 'src/total.ts')).toEqual(['src/|total|.ts']);
  expect(words(['aaaa'], 'aa')).toEqual(['aa', 'aa']);
  expect(words(['Nothing here'], '  ')).toEqual([]);
  // In lower case this letter is two, which must not move the places after it.
  expect(words(['İstanbul, then Total'], 'Total')).toEqual(['Total']);
});
