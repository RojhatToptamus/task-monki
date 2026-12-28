import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AttachmentDescriptor, TaskAttachmentRecord } from '../../shared/attachments';
import { StoredAttachment } from './Attachment';

it('allows selecting a filename without opening its preview, then restores focus after preview', async () => {
  const attachment = { id: 'file', displayName: 'requirements.txt', kind: 'text', byteCount: 5 } as AttachmentDescriptor;
  const onRead = vi.fn().mockResolvedValue({ ...attachment, bytes: new TextEncoder().encode('Hello').buffer });
  render(<ul><StoredAttachment attachment={attachment} onRead={onRead} /></ul>);
  const name = screen.getByRole('button', { name: attachment.displayName });
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(name);
  selection.addRange(range);
  fireEvent.click(name, { detail: 1 });
  expect(onRead).not.toHaveBeenCalled();
  expect(selection.toString()).toBe(attachment.displayName);
  selection.removeAllRanges();
  name.focus();
  fireEvent.click(name, { detail: 0 });
  expect(await screen.findByText('Hello')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(name));
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('says in place of its size that a kept file is missing or damaged, and offers nothing to open', () => {
  const onRead = vi.fn();
  const file = (displayName: string, kind: 'image' | 'text', fault: 'MISSING' | 'DAMAGED') => ({ id: displayName, displayName, kind, byteCount: 5, fault }) as TaskAttachmentRecord;
  render(<ul><StoredAttachment attachment={file('plan.png', 'image', 'MISSING')} onRead={onRead} /><StoredAttachment attachment={file('notes.txt', 'text', 'DAMAGED')} onRead={onRead} /></ul>);
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['plan.pngMissing', 'notes.txtDamaged']);
  expect(screen.queryByRole('button')).toBeNull();
  expect(onRead).not.toHaveBeenCalled();
});

it('shows every picture of a message, although the host lets few reads run at once and refuses some', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly tell: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { this.tell([{ isIntersecting: true }]); }
    disconnect() {}
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1200, height: 700, close: () => undefined }));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as RenderingContext);
  let running = 0;
  let refused = false;
  const onRead = vi.fn(async () => {
    if (running) throw new Error('Too many attachment operations are in progress.');
    if (!refused && onRead.mock.calls.length === 2) {
      refused = true;
      throw new Error('Too many attachment operations are in progress.');
    }
    running += 1;
    await new Promise((resolve) => setTimeout(resolve, 1));
    running -= 1;
    return { attachmentId: 'file', displayName: 'shot.png', kind: 'image' as const, mediaType: 'image/png', byteCount: 1, bytes: new ArrayBuffer(1) };
  });
  const files = ['one.png', 'two.png', 'three.png', 'four.png'].map((displayName) => ({ id: displayName, displayName, kind: 'image', byteCount: 5 } as AttachmentDescriptor));
  const { container } = render(<ul>{files.map((file) => <StoredAttachment key={file.id} attachment={file} onRead={onRead} />)}</ul>);
  await waitFor(() => expect(drawImage).toHaveBeenCalledTimes(4), { timeout: 3_000 });
  // The sign of a picture that is not there yet has gone from each.
  await waitFor(() => expect(container.querySelectorAll('svg')).toHaveLength(0));
  expect(onRead).toHaveBeenCalledTimes(5);
});
