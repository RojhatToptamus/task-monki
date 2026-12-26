/** A place in a line that is made of several pieces of text. */
export interface TextPlace {
  part: number;
  offset: number;
}

/** Where `query` stands in a line, whatever its case, as places in the line's pieces. */
export function textMatches(parts: readonly string[], query: string): Array<{ start: TextPlace; end: TextPlace }> {
  const text = parts.join('');
  const lower = text.toLowerCase();
  // A few letters change their length in lower case, which would move every place after them.
  const same = lower.length === text.length;
  const haystack = same ? lower : text;
  const needle = same ? query.trim().toLowerCase() : query.trim();
  const found: Array<{ start: TextPlace; end: TextPlace }> = [];
  if (!needle) return found;
  for (let from = haystack.indexOf(needle); from >= 0; from = haystack.indexOf(needle, from + needle.length)) {
    found.push({ start: placeOf(parts, from, false), end: placeOf(parts, from + needle.length, true) });
  }
  return found;
}

/** An end stays in the piece it closes; a start opens the next one. */
function placeOf(parts: readonly string[], index: number, closes: boolean): TextPlace {
  let before = 0;
  for (let part = 0; part < parts.length; part += 1) {
    const length = parts[part]!.length;
    if (index < before + length || (closes && index === before + length)) return { part, offset: index - before };
    before += length;
  }
  return { part: parts.length - 1, offset: parts.at(-1)!.length };
}
