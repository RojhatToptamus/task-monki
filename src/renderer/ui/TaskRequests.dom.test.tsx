import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { TeamRequest } from '../api/hubClient';
import { Thread } from '../parts/Thread';
import { RequestComposer, TaskRequests } from './TaskRequests';

const at = Date.parse('2026-08-20T10:00:00.000Z');
const request = (over: Partial<TeamRequest>): TeamRequest => ({
  id: 'request-1', mine: false, status: 'OPEN', authorName: 'Dana Fox', authorRemoved: false, text: 'Show the tax in its own line.', context: null,
  reply: null, replyBy: null, mode: null, followsRequestId: null, judged: false, createdAt: at, updatedAt: at, ...over
});

it('lets the driver decline a request with a reply, and gives the focus back where a reply is not sent', () => {
  const onDecline = vi.fn();
  const open = request({});
  render(<Thread label="Requests"><TaskRequests list={{ driving: true, others: 0, requests: [request({ id: 'request-0', status: 'CONFIRMED' }), open] }} heading={false} pending={new Set()} errors={new Map()}
    delivery={{ mode: 'QUEUE', runId: 'run-1', label: 'Send after this turn' }} onAccept={vi.fn()} onDecline={onDecline} onJudge={vi.fn()} /></Thread>);
  const row = within(screen.getAllByRole('listitem')[1]!);
  // Declining stands before the step that passes it on.
  expect(row.getAllByRole('button').map((step) => step.textContent)).toEqual(['Decline', 'Send after this turn']);

  fireEvent.click(row.getByRole('button', { name: 'Decline' }));
  const reply = row.getByRole('textbox', { name: 'Reply to Dana Fox' });
  expect(document.activeElement).toBe(reply);
  fireEvent.keyDown(reply, { key: 'Escape' });
  expect(document.activeElement).toBe(row.getByRole('button', { name: 'Decline' }));
  expect(onDecline).not.toHaveBeenCalled();

  fireEvent.click(row.getByRole('button', { name: 'Decline' }));
  fireEvent.change(row.getByRole('textbox'), { target: { value: ' We keep it for now. ' } });
  fireEvent.keyDown(row.getByRole('textbox'), { key: 'Enter', metaKey: true });
  expect(onDecline).toHaveBeenCalledExactlyOnceWith(open, 'We keep it for now.');
});

it('sends a request once it has words, and never while it is sent', () => {
  const onSend = vi.fn();
  const composer = (draft: string, sending = false) => <RequestComposer draft={draft} sending={sending} driver="Rio Lane" onDismissPointed={vi.fn()} onDraftChange={vi.fn()} onSend={onSend} />;
  const { rerender } = render(composer('  '));
  const send = () => fireEvent.keyDown(screen.getByRole('textbox', { name: 'Request' }), { key: 'Enter', metaKey: true });
  send();
  rerender(composer('Make the total larger', true));
  send();
  expect(onSend).not.toHaveBeenCalled();
  rerender(composer('Make the total larger'));
  send();
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(onSend).toHaveBeenCalledTimes(2);
});
