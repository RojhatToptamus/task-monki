import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DesignFrame } from './DesignFrame';

const ORIGIN = 'https://pqrstuvwxyzabcdefghijklmn.previews.example';

// React runs a passive effect in a task after the commit that put the frame in the page; on a busy
// machine a test's next step, or the frame's first message, can come first. The frame starts
// loading at that commit, so the page takes its messages from then on: here, posted in the
// commit's own microtask.
it('takes a link from its frame from the moment the frame is in the page', async () => {
  const onLink = vi.fn();
  const source = { enter: vi.fn(async () => ({ origin: ORIGIN, url: `${ORIGIN}/__tm/enter?ticket=one` })), onLink };
  let posted = false;
  const observer = new MutationObserver(() => {
    const frame = document.querySelector('iframe');
    if (!frame || posted) return;
    posted = true;
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'task-monki-design-link', url: 'https://example.com/pricing' }, origin: ORIGIN, source: frame.contentWindow
    }));
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    render(<DesignFrame revision="generation-1:published" title="Quiet portfolio preview" source={source} onFailed={() => undefined} />);
    await screen.findByTitle('Quiet portfolio preview');
    await waitFor(() => expect(posted).toBe(true));
  } finally {
    observer.disconnect();
  }
  expect(onLink).toHaveBeenCalledWith({ url: 'https://example.com/pricing', host: 'example.com' });
});
