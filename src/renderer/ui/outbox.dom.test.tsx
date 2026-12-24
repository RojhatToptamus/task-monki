import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OutboxMessages, useOutbox, type OutboxMessage } from './outbox';

describe('a message that was not sent', () => {
  // Catches a Retry that sends the old words with whatever files the composer holds now.
  it('offers Retry only while the composer holds the files it went with, and Edit always', () => {
    const failed: OutboxMessage = { id: 'm1', text: 'Round the totals.', at: '2026-11-27T10:00:00.000Z', delivering: false, sentWith: 'file-a', failed: 'The host refused it.' };
    const props = { messages: [failed], onRetry: vi.fn(), onEdit: vi.fn() };
    const view = render(<OutboxMessages {...props} holding="file-a" />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    view.rerender(<OutboxMessages {...props} holding="file-b" />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    view.rerender(<OutboxMessages {...props} />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
  });

  // Catches a queued message that comes back as "sending" once the person withdraws it.
  it('leaves for good once the host records it, even after that record leaves', async () => {
    const records = new Set<string>();
    const { result, rerender } = renderHook(() => useOutbox((id) => records.has(id)));
    let id = '';
    await act(async () => { id = result.current.send('Log the totals.', async () => undefined, { queued: true }); });
    expect(result.current.messages.map((message) => message.text)).toEqual(['Log the totals.']);
    records.add(id);
    rerender();
    expect(result.current.messages).toEqual([]);
    records.delete(id);
    rerender();
    expect(result.current.messages).toEqual([]);
  });
});
