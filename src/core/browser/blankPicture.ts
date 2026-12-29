import { inflateSync } from 'node:zlib';

/** Bytes of a pixel, by the color type of a PNG: Chrome writes 8 bits for each color. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Whether nothing is on a picture: every pixel has the color of the first. A page whose scripts failed looks so. */
export function isBlank(png: Buffer): boolean {
  const [width, height, depth, channels] = [png.readUInt32BE(16), png.readUInt32BE(20), png[24], CHANNELS[png[25]!]];
  if (depth !== 8 || !channels || png[28] !== 0) throw new Error('This picture is no plain PNG.');
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const data = inflateSync(Buffer.concat(parts));
  const line = width * channels;
  let above = Buffer.alloc(line);
  for (let row = 0; row < height; row += 1) {
    const from = row * (line + 1) + 1;
    const filter = data[from - 1]!;
    const now = data.subarray(from, from + line);
    for (let index = 0; index < line; index += 1) {
      const left = index < channels ? 0 : now[index - channels]!;
      const up = above[index]!;
      const corner = index < channels ? 0 : above[index - channels]!;
      now[index] = now[index]! + [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]!;
      if (now[index] !== data[1 + (index % channels)]) return false;
    }
    above = now;
  }
  return true;
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [toLeft, toUp, toCorner] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
}
