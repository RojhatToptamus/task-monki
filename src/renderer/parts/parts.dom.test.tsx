import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EXAMPLES, jobOf, PartsPage } from '../../dev/parts';
import { Bubble } from './Bubble';
import { Button } from './Button';
import { Card } from './Card';
import { Dialog } from './Dialog';
import { Field } from './Field';
import { Select } from './Select';
import SET from './set.json';
import { TextField } from './TextField';
import { Tooltip, TooltipProvider } from './Tooltip';

const names = Object.values(SET).flat();

describe('the reference page', () => {
  it('shows each part of the set, with what it is for', () => {
    const { container } = render(<PartsPage />);
    const shown = names.map((name) => container.ownerDocument.getElementById(name)!);
    expect(names.filter((name, index) => !shown[index]?.lastElementChild?.childElementCount)).toEqual([]);
    expect(names.filter((name) => !jobOf(name))).toEqual([]);
    expect(Object.keys(EXAMPLES).sort()).toEqual([...names].sort());
  });
});

describe('a step that waits', () => {
  it('keeps its place for the keyboard, says why once beside the steps of its card, and does not run', () => {
    const run = vi.fn();
    render(<Card title="Needs changes" steps={[<Button key="ask" look="main" held="Codex is turned off" onPress={run}>Request changes</Button>, <Button key="again" held="Codex is turned off" onPress={run}>Run review again</Button>]} />);
    const step = screen.getByRole('button', { name: /^Request changes/ });
    step.focus();
    fireEvent.click(step);
    expect(document.activeElement).toBe(step);
    expect(run).not.toHaveBeenCalled();
    expect(document.getElementById(step.getAttribute('aria-describedby')!)?.textContent).toBe('Codex is turned off');
    expect(screen.getAllByText('Codex is turned off').filter((element) => !element.hidden)).toHaveLength(1);
  });

  it.each([
    ['in a card', (held?: string) => <Card title="Needs changes" steps={<Button held={held}>Request changes</Button>} />],
    ['alone', (held?: string) => <Button held={held}>Request changes</Button>]
  ])('keeps the focus when it no longer waits, %s', (_place, draw) => {
    const { rerender } = render(draw('Codex is turned off'));
    screen.getByRole('button', { name: /^Request changes/ }).focus();
    rerender(draw());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Request changes' }));
  });
});

describe('the steps of a card', () => {
  const card = <Card title="Push failed" steps={[<Button key="pull" look="main">Pull and push</Button>, <Button key="open">Open conversation</Button>]} />;
  const order = (place: HTMLElement) => within(place).getAllByRole('button').map((button) => button.textContent).filter(Boolean);

  it('begin with the main one on a page and end with it in a dialog, for the eye and the keyboard', () => {
    const { container } = render(card);
    expect(order(container)).toEqual(['Pull and push', 'Open conversation']);
    render(<Dialog title="Push" close={null} onClose={() => undefined}>{card}</Dialog>);
    expect(order(screen.getByRole('dialog'))).toEqual(['Open conversation', 'Pull and push']);
  });
});

describe('a field', () => {
  it('gives its control a name, its help, and in place of the help what is wrong', () => {
    const field = (error?: string) => <><Field label="Branch" help="The branch to start from" error={error}><TextField value="mian" onChange={() => undefined} /></Field>
      <Field label="Repository" error={error}><Select label="Repository" value="a" options={[{ value: 'a', label: 'storefront' }]} /></Field></>;
    const { rerender } = render(field());
    const input = screen.getByRole('textbox', { name: 'Branch' });
    const says = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-describedby')!)?.textContent;
    expect(says(input)).toBe('The branch to start from');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    rerender(field('No branch has this name'));
    for (const control of [input, screen.getByRole('combobox', { name: 'Repository' })]) {
      expect(says(control)).toBe('No branch has this name');
      expect(control.getAttribute('aria-invalid')).toBe('true');
    }
  });
});

describe('the words of a person', () => {
  it('stand as they were written, and what they quote stands as a quote without its marks', () => {
    const { container, rerender } = render(<Bubble>{'a > b\n  and more'}</Bubble>);
    expect(container.querySelector('blockquote')).toBeNull();
    expect(container.textContent).toContain('a > b\n  and more');
    rerender(<Bubble>{'Look:\n> Use **one** map.\n>\n> Not two.\n\nDo that.'}</Bubble>);
    const quote = container.querySelector('blockquote')!;
    expect([...quote.querySelectorAll('p')].map((line) => line.textContent)).toEqual(['Use one map.', 'Not two.']);
    expect(container.textContent).not.toContain('>');
    expect(screen.getByText('Do that.')).toBeTruthy();
  });
});

describe('the names of signs', () => {
  it('follow a pointer that jumps from sign to sign, and go with one that leaves the window', async () => {
    render(<TooltipProvider><Tooltip label="Inbox"><button>in</button></Tooltip><Tooltip label="Previews"><button>pre</button></Tooltip></TooltipProvider>);
    const [first, second] = [screen.getByText('in'), screen.getByText('pre')];
    const shown = () => screen.queryAllByRole('tooltip').map((name) => name.textContent);
    fireEvent.pointerMove(first, { pointerType: 'mouse' });
    await waitFor(() => expect(shown()).toEqual(['Inbox']));
    // A fast hand gives one event on the next sign, and none in between.
    fireEvent.pointerLeave(first, { pointerType: 'mouse' });
    fireEvent.pointerMove(second, { pointerType: 'mouse' });
    await waitFor(() => expect(shown()).toEqual(['Previews']));
    // Out of the window nothing tells of the pointer any more.
    fireEvent.pointerLeave(second, { pointerType: 'mouse' });
    await waitFor(() => expect(shown()).toEqual([]));
  });
});
