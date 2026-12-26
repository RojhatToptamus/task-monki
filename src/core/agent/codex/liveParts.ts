import { LiveRedaction } from '../liveRedaction';
import { LIVE_OUTPUT_INTERVAL_MS } from '../runOutput';
import type { CodexShownPart } from './CodexRpcClient';

/** A command can write far more than a person can read as it runs: only its newest output waits to be shown. */
const COMMAND_TAIL_CHARS = 8 * 1024;

/** What came of one item since it was shown last. */
export interface CodexLiveText {
  threadId: string;
  turnId: string;
  itemId: string;
  kind: 'MESSAGE' | 'COMMAND';
  text: string;
  redaction: LiveRedaction;
}

/**
 * The parts of the items that one connection writes, on their way to the screen. They are gathered, so a fast stream asks
 * for its turn a few times a second and not with each part. Nothing here is stored: the completed item holds the same text.
 */
export class CodexLiveParts {
  private readonly items = new Map<string, CodexLiveText>();
  private readonly waiting = new Set<CodexLiveText>();
  private timer?: NodeJS.Timeout;
  private shownAt = -Infinity;
  private closed = false;

  constructor(
    /** Shows what came, in its place among the connection's other messages. */
    private readonly show: (texts: readonly CodexLiveText[]) => void,
    private readonly sensitiveValues: () => readonly string[]
  ) {}

  add({ method, params: { threadId, turnId, itemId, delta } }: CodexShownPart): void {
    if (this.closed || !delta) return;
    const key = `${threadId}\n${turnId}\n${itemId}`;
    let item = this.items.get(key);
    if (!item) {
      item = { threadId, turnId, itemId, kind: method === 'item/agentMessage/delta' ? 'MESSAGE' : 'COMMAND', text: '', redaction: new LiveRedaction(this.sensitiveValues) };
      this.items.set(key, item);
    }
    item.text += delta;
    if (item.kind === 'COMMAND' && item.text.length > COMMAND_TAIL_CHARS * 2) {
      item.text = item.text.slice(-COMMAND_TAIL_CHARS);
      item.redaction.skip();
    }
    this.waiting.add(item);
    this.timer ??= setTimeout(() => this.flush(), Math.max(0, this.shownAt + LIVE_OUTPUT_INTERVAL_MS - performance.now())).unref();
  }

  /** Shows what waits now, before the connection's next message. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.waiting.size === 0) return;
    const texts = [...this.waiting].map((item) => ({ ...item }));
    for (const item of this.waiting) item.text = '';
    this.waiting.clear();
    this.shownAt = performance.now();
    this.show(texts);
  }

  /** An item, or every item of a turn, came to its end: its record says the rest. */
  end(turnId: string, itemId?: string): void {
    for (const [key, item] of this.items) if (item.turnId === turnId && (itemId === undefined || item.itemId === itemId)) this.items.delete(key);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.items.clear();
    this.waiting.clear();
  }
}
