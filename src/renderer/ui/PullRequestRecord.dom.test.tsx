import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PullRequestRefresh } from './PullRequestRecord';
import { waits } from '../test/rank';

describe('PullRequestRefresh', () => {
  it('keeps the time of the last read while it cannot refresh, and the control says why to the keyboard too', () => {
    const description = (element: HTMLElement) => (element.getAttribute('aria-describedby') ?? '').split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    const refresh = (disabled: boolean) => (
      <PullRequestRefresh updated="Updated 2m ago" noun="pull request" disabled={disabled}
        reason={disabled ? 'GitHub action is in progress.' : undefined} onRefresh={vi.fn()} />
    );
    const { rerender } = render(refresh(true));
    const button = screen.getByRole('button', { name: 'Refresh pull request' }) as HTMLButtonElement;
    expect(waits(button)).toBe(true);
    expect(description(button)).toBe('GitHub action is in progress.');
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(screen.getByText('Updated 2m ago')).toBeDefined();

    rerender(refresh(false));
    expect(waits(button)).toBe(false);
    expect(button.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.getByText('Updated 2m ago')).toBeDefined();
  });
});
