import { afterEach, expect, it, vi } from 'vitest';
import { openPreviewWindow, type PreviewWindowEvent } from './previewWindow';

const ORIGIN = 'http://pabcdefghijklmnopqrstuvwx.previews.localhost:4410';
const LINK = `${ORIGIN}/__tm/enter?ticket=t-1`;

/** The window the task page opened: it records what is posted to it and where it was sent. */
class FakeWindow {
  closed = false;
  readonly location = { href: '' };
  readonly posted: Array<{ message: unknown; targetOrigin: string }> = [];
  postMessage(message: unknown, targetOrigin: string) { this.posted.push({ message, targetOrigin }); }
  focus() {}
  close() { this.closed = true; }
}

function harness(opened: FakeWindow | null = new FakeWindow()) {
  const host = Object.assign(new EventTarget(), { open: vi.fn(() => opened) });
  const events: PreviewWindowEvent[] = [];
  let answer!: (link: { origin: string; url: string }) => void;
  const open = vi.fn(() => new Promise<{ origin: string; url: string }>((resolve) => { answer = resolve; }));
  const preview = openPreviewWindow({ taskId: 'task-1', open, onEvent: (event) => events.push(event), host: host as unknown as Window, helloMs: 100, readyWithinMs: 1_000 });
  const deliver = (data: unknown, from: { origin?: string; source?: unknown } = {}) =>
    host.dispatchEvent(Object.assign(new Event('message'), { data, origin: from.origin ?? ORIGIN, source: from.source ?? opened }));
  return { host, opened, events, open, preview, deliver, answer: (link = { origin: ORIGIN, url: LINK }) => answer(link) };
}

afterEach(() => {
  vi.useRealTimers();
});

it('reads only messages from the preview window on the preview\'s exact origin, and posts only to that origin', async () => {
  vi.useFakeTimers();
  const { opened, events, preview, deliver, answer } = harness();
  const ready = { type: 'task-monki.preview.ready', version: 1, path: '/cart' };
  // Before the hub has answered, the window holds nothing that may speak.
  deliver(ready);
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(opened!.location.href).toBe(LINK);

  deliver(ready, { origin: 'http://pzzzzzzzzzzzzzzzzzzzzzzzz.previews.localhost:4410' });
  deliver(ready, { source: new FakeWindow() });
  deliver({ ...ready, path: '/cart', run: 'rm -rf' });
  expect(events.map((event) => event.kind)).toEqual(['loading']);

  deliver(ready);
  expect(events.at(-1)).toEqual({ kind: 'ready', path: '/cart' });
  await vi.advanceTimersByTimeAsync(100);
  preview.point();
  expect(opened!.posted.map((post) => post.targetOrigin)).toEqual([ORIGIN, ORIGIN]);
  expect(opened!.posted.map((post) => (post.message as { type: string }).type)).toEqual(['task-monki.preview.hello', 'task-monki.preview.point']);
});

it('says pointing is unavailable while the page does not answer, and stops listening when the window closes', async () => {
  vi.useFakeTimers();
  const { opened, events, deliver, answer } = harness();
  const ready = (path: string) => deliver({ type: 'task-monki.preview.ready', version: 1, path });
  answer();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(events.map((event) => event.kind)).toEqual(['loading', 'unavailable']);

  // A page that answers late is ready; one reached later whose policy blocks the script is not.
  ready('/');
  for (let hello = 0; hello < 2; hello += 1) {
    await vi.advanceTimersByTimeAsync(100);
    ready('/');
  }
  await vi.advanceTimersByTimeAsync(300);
  expect(events.map((event) => event.kind)).toEqual(['loading', 'unavailable', 'ready', 'unavailable']);
  ready('/account');
  expect(events.at(-1)).toEqual({ kind: 'ready', path: '/account' });

  opened!.closed = true;
  await vi.advanceTimersByTimeAsync(100);
  ready('/');
  expect(events.map((event) => event.kind)).toEqual(['loading', 'unavailable', 'ready', 'unavailable', 'ready', 'closed']);
});

it('reports a blocked pop-up without asking the hub for a link', () => {
  const { events, open } = harness(null);
  expect(events).toEqual([{ kind: 'blocked' }]);
  expect(open).not.toHaveBeenCalled();
});
