import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePending } from './pending';

function Mark({ active, hold }: { active: boolean; hold?: boolean }) {
  return usePending(active, hold === undefined ? {} : { hold }) ? <span role="status">Checking…</span> : null;
}

describe('a pending mark', () => {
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

  // Catches a mark that flashes for a quick action, or one that vanishes the frame after it appears.
  it('shows nothing for a wait shorter than the delay, and once shown stays for the hold', () => {
    const view = render(<Mark active />);
    act(() => vi.advanceTimersByTime(200));
    view.rerender(<Mark active={false} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('status')).toBeNull();

    view.rerender(<Mark active />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole('status')).toBeTruthy();
    view.rerender(<Mark active={false} />);
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByRole('status')).toBeTruthy();
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByRole('status')).toBeNull();
  });

  // Catches a working line that lingers beside the content that replaced it.
  it('leaves at once without the hold where content replaces it', () => {
    const view = render(<Mark active hold={false} />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole('status')).toBeTruthy();
    view.rerender(<Mark active={false} hold={false} />);
    act(() => vi.advanceTimersByTime(0));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
