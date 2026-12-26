import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostRequestError } from '../api/hostTransports';
import { ActionError } from './Notice';
import { useAction } from './useAction';

describe('a surface\'s steps', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty('--motion-wait', '300ms');
    document.documentElement.style.setProperty('--motion-hold', '500ms');
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.style.removeProperty('--motion-wait');
    document.documentElement.style.removeProperty('--motion-hold');
  });

  // Catches a busy control that runs its step again while it still shows busy, or a hold that
  // refuses the person's next, different step (a sign-in's "Use a code instead").
  it('refuses the marked control during its hold and lets another step run', async () => {
    const { result } = renderHook(() => useAction<'sign-in' | 'code'>());
    let finish: () => void = () => undefined;
    const signIn = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    let first: Promise<boolean> | undefined;
    act(() => { first = result.current.run(signIn, 'sign-in'); });
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(result.current.state('sign-in').pending).toBe(true);
    await act(async () => { finish(); await first; });

    // Ended, its mark holds a moment: a second press there is refused, another step is not.
    expect(result.current.state('sign-in').busy).toBe(true);
    let again = true;
    await act(async () => { again = await result.current.run(signIn, 'sign-in'); });
    expect(again).toBe(false);
    expect(signIn).toHaveBeenCalledTimes(1);
    const code = vi.fn(async () => undefined);
    let ran = false;
    await act(async () => { ran = await result.current.run(code, 'code'); });
    expect(ran).toBe(true);
    expect(code).toHaveBeenCalledTimes(1);
  });
});

it('keeps the engine\'s own words behind Details', () => {
  render(<ActionError error={new HostRequestError('That did not work.', 'FAILED', false, undefined, undefined, undefined, 'Run 7 has no owner.')} />);
  expect(screen.getByRole('alert').textContent).toContain('That did not work.');
  expect(screen.getByText('Run 7 has no owner.').closest('details')?.open).toBe(false);
});
