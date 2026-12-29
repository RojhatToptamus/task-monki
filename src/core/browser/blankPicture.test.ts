import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { isBlank } from './blankPicture';

/** A PNG of two colors for each pixel row as its filter writes it. The checksums are left out: Chrome made the real ones. */
function png(width: number, rows: Buffer[]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(rows.length, 4);
  header.set([8, 2], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const [PLAIN, LEFT, UP, AVERAGE, PAETH] = [0, 1, 2, 3, 4];

describe('an empty picture', () => {
  it('is one color, however its rows are written', () => {
    const color = [250, 250, 247];
    const row = (filter: number, bytes: number[]) => Buffer.from([filter, ...bytes]);
    const half = color.map((value) => value - (value >> 1));
    const rest = color.map((value) => value - ((value + value) >> 1));
    const same = [row(PLAIN, [...color, ...color]), row(LEFT, [...color, 0, 0, 0]), row(UP, [0, 0, 0, 0, 0, 0]), row(AVERAGE, [...half, ...rest]), row(PAETH, [0, 0, 0, 0, 0, 0])];
    expect(isBlank(png(2, same))).toBe(true);
    // One dot in the last row is something to see.
    expect(isBlank(png(2, [...same, row(UP, [0, 0, 0, 0, 1, 0])]))).toBe(false);
  });
});
