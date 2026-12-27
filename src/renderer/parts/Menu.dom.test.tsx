import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Menu } from './Menu';

describe('Menu trigger dismissal', () => {
  it('closes when its trigger is clicked from the focused menu', async () => {
    render(<Menu label="Conversation actions" trigger="Options" items={[{ label: 'Archive', onSelect: vi.fn() }]} />);
    const trigger = screen.getByRole('button');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu');
    act(() => menu.focus());

    fireEvent(trigger, new MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
    act(() => trigger.focus());
    fireEvent.click(trigger);

    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('focuses the selected delivery choice, navigates with arrow keys, and returns focus on Escape', async () => {
    const onSelect = vi.fn();
    render(<Menu label="Instruction delivery" selection="single" trigger="After run" items={[
      { label: 'Queue after run', pressed: true, onSelect },
      { label: 'Send now', pressed: false, onSelect }
    ]} />);
    const trigger = screen.getByRole('button', { name: 'Instruction delivery' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Queue after run' })));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Send now' })));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(onSelect).not.toHaveBeenCalled();
  });

});

describe('a menu that fades away', () => {
  beforeEach(() => {
    document.documentElement.style.setProperty('--motion-leave', '60ms');
    // As browsers do, and this document does not: nothing in an inert part takes the focus.
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (!this.closest('[inert]')) focus.call(this, options);
    });
  });
  afterEach(() => {
    document.documentElement.style.removeProperty('--motion-leave');
    vi.restoreAllMocks();
  });

  it('leaves the focus in the field that its step opened, while the pointer goes and once it is gone', async () => {
    function Named() {
      const [open, setOpen] = useState(false);
      return <><Menu label="Options" items={[{ label: 'Rename', onSelect: () => setOpen(true) }]} />{open ? <input aria-label="Name" autoFocus /> : null}</>;
    }
    render(<Named />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Options' }), { key: 'ArrowDown' });
    const item = screen.getByRole('menuitem', { name: 'Rename' });
    fireEvent.click(item);
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(item.isConnected).toBe(true);
    // The pointer leaves the item, as the fading menu takes none. This document knows no kind of pointer.
    fireEvent(item, Object.assign(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }), { pointerType: 'mouse' }));
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(item.isConnected).toBe(false));
    // The menu's button has its turn a moment after that.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(document.activeElement).toBe(field);
  });
});
