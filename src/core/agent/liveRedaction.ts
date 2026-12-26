import { credentialPrefixCarryLength, REDACTED_CREDENTIAL, redactCredentialText } from './AgentCredentialRedaction';

/** As much of a line without an end is read again with each part, whatever the whole text has grown to. */
const WINDOW_CHARS = 1_024;
/** Held text past this is not waited for: the complete text shows it. */
const HELD_CHARS = 16_384;
const KEY_BEGINS = /-----BEGIN(?: [A-Z ]{0,60}(?:-{0,5}$|-----)|$)/u;
const KEY_ENDS = /-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/u;
/** A line of a key's body, or its last one. */
const KEY_LINE = /^\s*(?:[A-Za-z0-9+/=]{16,}|=[A-Za-z0-9+/]{4}|-----END [A-Z -]+)?\s*$/u;
/** A character that no key has after its first line, so the marker was only named. */
const NOT_IN_KEY = /[^A-Za-z0-9+/=\s:,._[\]-]/u;
/** A name whose value can be a credential of several words: the rest of its line waits for the line's end. */
const NAMED_VALUE = /(?:key|token|secret|password|passwd|credentials?|authorization|cookie)["']?[ \t]*[:=]/iu;

/**
 * Redacts a text that comes in parts, so it can be shown before it is whole. A part can end in the middle of a credential:
 * a word is shown once it ended, a named value once its line ended, a key once it can be recognized, and each part is read
 * together with the line that it continues. The complete text is redacted by its own way; this one is for the screen alone.
 */
export class LiveRedaction {
  /** The line under way as it came, and what of it was shown. */
  private line = '';
  private shown = '';
  /** Too much was held: nothing is shown until the line ends, or at all for a key. */
  private quiet?: 'LINE' | 'ALWAYS';
  /** Text was left out, so the next whole lines can be the rest of a key. */
  private afterGap = false;

  constructor(private readonly sensitiveValues: () => readonly string[]) {}

  /** Some of the text is left out before the next part: that part is shown from its first whole line on. */
  skip(): void {
    this.line = this.shown = '';
    this.quiet = undefined;
    this.afterGap = true;
  }

  /** What can be shown now that `text` came. */
  add(text: string): string {
    if (this.quiet === 'ALWAYS') return '';
    if (this.quiet === 'LINE') {
      const end = text.indexOf('\n');
      if (end < 0) return '';
      this.quiet = undefined;
      text = text.slice(end);
    }
    this.line += text;
    if (this.afterGap) {
      const rest = afterKeyLines(this.line);
      if (rest === undefined) {
        this.line = this.line.slice(-WINDOW_CHARS);
        return '';
      }
      this.line = rest;
      this.afterGap = false;
    }
    const sensitive = this.sensitiveValues();
    let end = this.settledEnd(sensitive);
    const key = KEY_BEGINS.exec(this.line);
    const keyOpen = key !== null && key.index < this.line.length && !KEY_ENDS.test(this.line.slice(key.index, end)) && !NOT_IN_KEY.test(this.line.slice(key.index + key[0].length));
    if (keyOpen) end = Math.min(end, key.index);
    const whole = this.line.slice(0, end);
    const ready = this.take(whole, sensitive);
    if (this.line.length - end > HELD_CHARS) {
      this.quiet = keyOpen ? 'ALWAYS' : 'LINE';
      this.line = this.shown = '';
      return ready + REDACTED_CREDENTIAL;
    }
    const lineEnd = whole.lastIndexOf('\n');
    const from = whole.length - lineEnd > WINDOW_CHARS ? Math.max(lineEnd, whole.trimEnd().search(/\s\S*$/u)) : lineEnd;
    if (from >= 0) {
      this.line = this.line.slice(from + 1);
      this.shown = redactCredentialText(whole.slice(from + 1), sensitive);
    }
    return ready;
  }

  /** Where the text ends that no later part can turn into a credential, a key aside. */
  private settledEnd(sensitive: readonly string[]): number {
    const lineStart = this.line.lastIndexOf('\n') + 1;
    const named = NAMED_VALUE.exec(this.line.slice(lineStart));
    let end = named ? lineStart + named.index : this.line.length;
    for (;;) {
      while (end > 0 && this.line[end - 1]! > ' ' && this.line[end - 1]! <= '~') end -= 1;
      const carry = credentialPrefixCarryLength(this.line.slice(0, end), sensitive);
      if (!carry) return end;
      end -= carry;
    }
  }

  private take(whole: string, sensitive: readonly string[]): string {
    const redacted = redactCredentialText(whole, sensitive);
    // Text that changed behind what was shown stays as it was until the complete text comes.
    const ready = redacted.startsWith(this.shown) ? redacted.slice(this.shown.length) : '';
    this.shown = redacted;
    return ready;
  }
}

/** A text that begins in the middle, from its first whole line that is not of a key; undefined while there is none. */
function afterKeyLines(text: string): string | undefined {
  let at = text.indexOf('\n') + 1;
  while (at > 0) {
    const end = text.indexOf('\n', at);
    if (end < 0) return undefined;
    if (!KEY_LINE.test(text.slice(at, end))) return text.slice(at);
    at = end + 1;
  }
  return undefined;
}
