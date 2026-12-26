import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../ui/AppProviders';
import { ConfirmDialog } from './Dialog';
import { useNotify } from '../ui/NotifyContext';
import { useInputModality } from '../ui/useInputModality';
import { Presence } from './presence';
import { pieces } from './piece';

function Page() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Delete</button>
    <Presence>{open ? <ConfirmDialog title="Delete task?" body="It cannot be undone." confirmLabel="Delete task"
      onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} /> : null}</Presence>
  </>;
}

const layer = () => screen.getByRole('dialog', { name: 'Delete task?' }).closest<HTMLElement>('[data-presence]')!;

/** The end of a surface's exit, as the browser reports it. */
function exitEnds(element: Element) {
  const event = new Event('transitionend', { bubbles: true });
  Object.assign(event, { propertyName: 'opacity' });
  act(() => { element.dispatchEvent(event); });
}

describe('a surface that leaves', () => {
  beforeEach(() => document.documentElement.style.setProperty('--motion-leave', '120ms'));
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.style.removeProperty('--motion-leave');
  });

  // Catches a modal that vanishes at once, one that stays mounted after its exit, or focus lost with it.
  it('stays while it leaves, gives the focus back as it starts, and goes when its exit ends', async () => {
    render(<Page />);
    const trigger = screen.getByRole('button', { name: 'Delete' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = layer();
    expect(dialog.dataset.state).toBe('open');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(dialog.isConnected).toBe(true);
    expect(dialog.dataset.state).toBe('closed');
    await act(async () => undefined);
    expect(document.activeElement).toBe(trigger);

    exitEnds(dialog);
    expect(dialog.isConnected).toBe(false);
  });

  // Catches a surface that restarts its entrance, or never leaves when the exit's event does not come.
  it('turns back from where it is when reopened halfway, and goes after its exit time without the event', () => {
    vi.useFakeTimers();
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = layer();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete', hidden: true }));
    expect(layer()).toBe(dialog);
    expect(dialog.dataset.state).toBe('open');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    act(() => vi.advanceTimersByTime(120));
    expect(dialog.isConnected).toBe(false);
  });

  // Catches a surface that keeps a person waiting who works from the keyboard.
  it('goes at once when a key closes it, and takes its time again for the pointer', () => {
    document.documentElement.style.removeProperty('--motion-leave');
    const tokens = document.createElement('style');
    const rule = /:root\[data-last-input='key'\] \{[^}]*\}/.exec(readFileSync('src/renderer/styles/foundation.css', 'utf8'))![0];
    tokens.textContent = `:root { --motion-leave: 120ms; } ${rule}`;
    document.head.append(tokens);
    const Keyed = () => { useInputModality(); return <Page />; };
    render(<Keyed />);
    const open = () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); return layer(); };
    const byKey = open();
    fireEvent.keyDown(byKey.querySelector('button')!, { key: 'Escape' });
    expect(byKey.isConnected).toBe(false);
    const byPointer = open();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(byPointer.isConnected).toBe(true);
    tokens.remove();
  });
});

function Archive() {
  const notify = useNotify();
  return <button type="button" onClick={() => notify('Task archived.')}>Archive</button>;
}

describe('the toast', () => {
  afterEach(() => vi.useRealTimers());

  // Catches a toast that leaves from under the pointer before the person has read it or taken its step.
  it('stands while the pointer is on it, then for the time it had left', () => {
    vi.useFakeTimers();
    render(<AppProviders><Archive /></AppProviders>);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const toast = screen.getByText('Task archived.').closest(pieces('toast'))!;
    act(() => vi.advanceTimersByTime(4000));
    fireEvent.pointerEnter(toast);
    act(() => vi.advanceTimersByTime(10_000));
    expect(toast.isConnected).toBe(true);
    fireEvent.pointerLeave(toast);
    act(() => vi.advanceTimersByTime(150));
    expect(toast.isConnected).toBe(true);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByText('Task archived.')).toBeNull();
  });
});
