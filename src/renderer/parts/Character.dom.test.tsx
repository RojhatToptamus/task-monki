import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => [] as Array<{ kind: string; size: number; live: boolean; states: string[]; drops: number[]; gone: boolean }>);
vi.mock('../character/damla/damla', () => ({
  createDamla: (_canvas: unknown, { kind, size, live }: { kind: string; size: number; live: boolean }) => {
    const one = { kind, size, live, states: [] as string[], drops: [] as number[], gone: false };
    made.push(one);
    return { set: (state: string) => one.states.push(state), setDrops: (count: number) => one.drops.push(count), lookAt() {}, nudge() {}, setPlace() {}, destroy: () => { one.gone = true; } };
  },
  damlaStill: async () => ({ width: 1, height: 1 })
}));
vi.stubGlobal('OffscreenCanvas', class { getContext() { return { fillRect() {}, getImageData: () => ({ data: [25, 25, 27, 255] }) }; } });
HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;

const { Character, Perch } = await import('./Character');
const { Card } = await import('./Card');

beforeEach(() => { made.length = 0; });
/** Those on the page: one that nobody sees only keeps the shaders. */
const live = () => made.filter((one) => one.live && !one.gone);

it('has one that moves, with a drop for each agent that works, while those in lists are pictures', () => {
  const page = (running: number) => <>
    <Character kind="main" body={32} state="here" />
    <Character kind="factory" body={32} state="here" />
    <Perch id="monki" kind="main" body={32} state="asks" running={running} label="Monki asks you something"><Card key="refunds" title="How should refunds show up?" /></Perch>
  </>;
  const { rerender } = render(page(2));
  expect(live()).toMatchObject([{ kind: 'main', states: ['asks'], drops: [2] }]);
  rerender(page(3));
  expect(live()).toMatchObject([{ drops: [2, 3] }]);
});

it('goes on with its last picture on the next page, whose canvas is never empty', () => {
  const drawn: unknown[] = [];
  const own = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) { return { drawImage: (picture: unknown) => drawn.push([this, picture]) }; } as never;
  try {
    const { container, rerender } = render(<Character key="card" kind="triage" body={168} state="here" live />);
    const before = container.querySelector('canvas');
    rerender(<Character key="field" kind="triage" body={32} state="here" live />);
    expect(drawn).toEqual([[container.querySelector('canvas'), before]]);
  } finally {
    HTMLCanvasElement.prototype.getContext = own;
  }
});

it('leaves its words and its card where the person wants no character, and keeps a card that goes away from the keys', () => {
  const page = (card: boolean) => <Perch id="nobody" body={32} state="here" label="Issues is here" words="Your message is waiting">{card ? <Card key="limit" title="Claude is back at 21:00" /> : null}</Perch>;
  const { rerender, container } = render(page(true));
  expect(container.querySelector('canvas')).toBeNull();
  expect(screen.getByText('Your message is waiting')).toBeTruthy();
  // Without motion, as here, nothing of it stays.
  rerender(page(false));
  expect(screen.queryByText('Claude is back at 21:00')).toBeNull();
});

it('says a state in words once it lasts, and none that is over in a moment', () => {
  vi.useFakeTimers();
  try {
    const page = (label: string) => <Perch id="monki" kind="main" body={32} state="here" label={label} />;
    const { rerender } = render(page('Monki is here'));
    const said = () => screen.getByRole('status').textContent;
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(said()).toBe('Monki is here');
    rerender(page('Monki is thinking'));
    act(() => { vi.advanceTimersByTime(900); });
    rerender(page('Monki asks you something'));
    act(() => { vi.advanceTimersByTime(1_900); });
    expect(said()).toBe('Monki is here');
    act(() => { vi.advanceTimersByTime(200); });
    expect(said()).toBe('Monki asks you something');
  } finally {
    vi.useRealTimers();
  }
});
