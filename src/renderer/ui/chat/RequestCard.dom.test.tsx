import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRecord, InteractionRequestRecord } from '../../../shared/contracts';
import { renderWithHost, testHost } from '../../../testSupport/hostTestKit';
import { makeInteractionRequest, makeQuestionRequest } from '../../../testSupport/rendererRecords';
import type { HostFacts } from '../../api/hostClient';
import { questionInField, RequestCard } from './RequestCard';
import { piece } from '../../parts/piece';

type Respond = React.ComponentProps<typeof RequestCard>['onRespond'];

const RUNNER: HostFacts = { kind: 'runner', hostId: 'runner-1', name: 'studio-mac', presence: { state: 'ONLINE', lastSeenAt: null } };
const sessions = [{ id: 'session-1', worktreePath: '/work/task' }] as AgentSessionRecord[];

function show(requests: InteractionRequestRecord[], props: Partial<React.ComponentProps<typeof RequestCard>> = {}, facts?: HostFacts) {
  const onRespond = vi.fn<Respond>(async () => undefined);
  renderWithHost(testHost({}, facts ? { facts } : {}))(<RequestCard requests={requests} sessions={sessions} onRespond={onRespond} {...props} />);
  return { onRespond };
}
const click = (name: string | RegExp, role = 'button') => act(async () => { fireEvent.click(screen.getByRole(role, { name })); });
const more = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More answers' }), { key: 'ArrowDown' });
  return within(await screen.findByRole('menu', { name: 'More answers' }));
};

describe('leave to run a command', () => {
  const request = makeInteractionRequest({ request: { startedAtMs: 0, command: '/bin/zsh -lc \'cd app && npm ci\'', cwd: '/work/task/app', paths: ['/work/task'], reason: 'The tests need it.' } });

  it('is one command as it will run, with Yes and No', async () => {
    const { onRespond } = show([request]);
    const card = within(screen.getByRole('region', { name: 'Run this command?' }));
    expect(card.getByText('cd app && npm ci')).toBeTruthy();
    expect(card.getByText('The tests need it.')).toBeTruthy();
    // Its folder is the task's own, which is no news.
    expect([card.queryByText('Folder'), card.queryByText('Files')]).toEqual([null, null]);
    await click('No');
    await click('Yes');
    expect(onRespond.mock.calls).toEqual([
      [request, { interactionType: 'COMMAND_APPROVAL', action: 'DECLINE' }, undefined], [request, { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT' }, undefined]
    ]);
  });

  it('is refused with a reason written by keyboard, and Escape goes back to the answers without giving one', async () => {
    // A frame comes after the answers are back, as in a browser.
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => window.setTimeout(() => callback(0)));
    const { onRespond } = show([request]);
    await click('No, because…');
    const reason = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Reason' });
    expect(document.activeElement).toBe(reason());
    fireEvent.keyDown(reason(), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'No, because…' })));
    frames.mockRestore();
    expect(onRespond).not.toHaveBeenCalled();
    await click('No, because…');
    fireEvent.change(reason(), { target: { value: ' Use pnpm here. ' } });
    await act(async () => { fireEvent.keyDown(reason(), { key: 'Enter' }); });
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(request, { interactionType: 'COMMAND_APPROVAL', action: 'DECLINE' }, 'Use pnpm here.');
  });

  it('takes no reason with Enter while no answer can be sent', async () => {
    const onRespond = vi.fn<Respond>(async () => undefined);
    const card = (unavailable?: string) => <RequestCard requests={[request]} sessions={sessions} onRespond={onRespond} {...(unavailable ? { unavailable } : {})} />;
    const view = renderWithHost(testHost({}))(card());
    await click('No, because…');
    view.rerender(card('studio-mac is offline'));
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Reason' }), { key: 'Enter' }); });
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('is about the file and its lines where the agent asks to edit one', () => {
    show([makeInteractionRequest({ request: {
      startedAtMs: 0, reason: 'src/theme.ts', paths: ['/work/task/src/theme.ts', 'src/theme.ts'],
      commandActions: [{ kind: 'edit', title: 'src/theme.ts', content: [{ type: 'diff', path: '/work/task/src/theme.ts', oldText: 'light\n', newText: 'dark\n' }] }]
    } })]);
    const card = within(screen.getByRole('region', { name: 'Change this file?' }));
    expect(card.getByText('src/theme.ts')).toBeTruthy();
    expect(card.getByText(/^- light\s\+ dark$/u)).toBeTruthy();
    expect([card.queryByText('Why'), card.queryByText('Files')]).toEqual([null, null]);
  });

  it('shows all that a Yes would allow beyond the task: another folder, a network host, a warning', () => {
    show([makeInteractionRequest({
      request: { startedAtMs: 0, command: 'npm ci', cwd: '/Users/me/other', networkApprovalContext: { protocol: 'https', host: 'registry.npmjs.org' } },
      policyWarnings: ['It would run outside the task\'s worktree.'], allowedActions: ['DECLINE', 'CANCEL']
    })]);
    expect(screen.getByTitle('/Users/me/other')).toBeTruthy();
    expect(screen.getByText('https://registry.npmjs.org')).toBeTruthy();
    expect(screen.getByText('It would run outside the task\'s worktree.')).toBeTruthy();
    // What the policy does not allow is not offered.
    expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'No' })).toBeTruthy();
  });

  it('keeps answers that last in the menu, and a rule for later runs from everyone but the host\'s owner', async () => {
    const lasting = makeInteractionRequest({
      request: { startedAtMs: 0, command: 'npm ci', proposedExecPolicyAmendment: ['npm', 'ci'] }, allowedActions: ['ACCEPT', 'ACCEPT_FOR_SESSION', 'ACCEPT_EXEC_POLICY_AMENDMENT', 'DECLINE']
    });
    const { onRespond } = show([lasting]);
    const menu = await more();
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Yes, in this chat from now on', 'Yes, always for commands like this']);
    await act(async () => { fireEvent.click(menu.getAllByRole('menuitem')[1]!); });
    expect(onRespond.mock.lastCall![1]).toEqual({ interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT_EXEC_POLICY_AMENDMENT', amendment: ['npm', 'ci'] });
  });

  it('offers a runner\'s driver no rule that would change the runner', async () => {
    show([makeInteractionRequest({
      request: { startedAtMs: 0, command: 'npm ci', proposedExecPolicyAmendment: ['npm', 'ci'] }, allowedActions: ['ACCEPT', 'ACCEPT_FOR_SESSION', 'ACCEPT_EXEC_POLICY_AMENDMENT', 'DECLINE']
    })], {}, RUNNER);
    expect((await more()).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Yes, in this chat from now on']);
  });

  it('answers with the agent\'s own choice, and Yes is never one that it remembers', async () => {
    const { onRespond } = show([makeInteractionRequest({
      request: { startedAtMs: 0, command: 'npm ci', providerOptions: [
        { id: 'always', label: 'Allow npm in this project', action: 'ACCEPT', providerRemembersChoice: true },
        { id: 'once', label: 'Proceed', action: 'ACCEPT', providerRemembersChoice: false },
        { id: 'reject', label: 'Reject', action: 'DECLINE', providerRemembersChoice: false }
      ] }
    })]);
    await click('Yes');
    expect(onRespond.mock.lastCall![1]).toEqual({ interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT', providerOptionId: 'once' });
    await click('No');
    expect(onRespond.mock.lastCall![1]).toEqual({ interactionType: 'COMMAND_APPROVAL', action: 'DECLINE', providerOptionId: 'reject' });
    expect((await more()).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Allow npm in this project']);
  });
});

it('gives exactly the access that the card shows', async () => {
  const permissions = { fileSystem: { write: ['/work/task/src'], entries: [{ path: { type: 'path', path: '/work/task/src' }, access: 'write' as const }, { path: { type: 'path', path: '/etc' }, access: 'read' as const }] } };
  const { onRespond } = show([makeInteractionRequest({ type: 'PERMISSION_APPROVAL', request: { startedAtMs: 0, cwd: '/work/task', permissions }, allowedActions: ['GRANT_TURN', 'DECLINE'] })]);
  expect(screen.getByRole('region', { name: 'Give the agent more access?' })).toBeTruthy();
  // Each place once, by its own name inside the task.
  expect([...document.querySelectorAll('dl > div')].map((row) => row.textContent)).toEqual(['Writesrc', 'Read/etc']);
  await click('Yes');
  expect(onRespond.mock.lastCall![1]).toEqual({ interactionType: 'PERMISSION_APPROVAL', action: 'GRANT_TURN', permissions });
});

describe('a question with choices', () => {
  const currency = makeQuestionRequest([{ question: 'Which currency?', options: [{ label: 'Euro', description: 'As today' }, { label: 'Dollar', description: '' }] }]);
  const answer = (label: string) => ({ interactionType: 'USER_INPUT', action: 'ANSWER', answers: { 'question-1': [label] } });
  const shortcut = (key: string, options: object = { ctrlKey: true }) => act(async () => { fireEvent.keyDown(document.activeElement!, { key, ...options }); });

  it('is answered by one press, or by its number with the modifier from anywhere in the page', async () => {
    const { onRespond } = show([currency]);
    await click(/^Euro/u);
    await shortcut('2');
    expect(onRespond.mock.calls.map(([, decision]) => decision)).toEqual([answer('Euro'), answer('Dollar')]);
    // A plain digit is typing, and a number with no choice answers nothing.
    await shortcut('1', {});
    await shortcut('3');
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('takes the number only in the chat that the person is in', async () => {
    const respond = { main: vi.fn(async () => undefined), side: vi.fn(async () => undefined) };
    const chat = (name: 'main' | 'side') => (
      <div {...piece('chat')}><RequestCard requests={[currency]} sessions={sessions} onRespond={respond[name]} /><textarea aria-label={name} /></div>
    );
    renderWithHost(testHost({}))(<>{chat('main')}{chat('side')}</>);
    screen.getByRole('textbox', { name: 'side' }).focus();
    await shortcut('1');
    expect(respond.side).toHaveBeenCalledOnce();
    expect(respond.main).not.toHaveBeenCalled();
  });

  it('is sent once however often it is pressed', async () => {
    let finish: () => void = () => undefined;
    const onRespond = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    show([currency], { onRespond });
    await click(/^Euro/u);
    await click(/^Euro/u);
    await shortcut('2');
    expect(onRespond).toHaveBeenCalledOnce();
    await act(async () => finish());
  });
});

describe('several questions', () => {
  const request = makeQuestionRequest([
    { question: 'Which checks?', allowsMultiple: true, options: [{ label: 'Unit', description: '' }, { label: 'Build', description: '' }] },
    { question: 'What stays?' },
    { question: 'Which size?', options: [{ label: 'Small', description: '' }, { label: 'Large', description: '' }] }
  ]);

  it('go out together once each has an answer', async () => {
    const { onRespond } = show([request]);
    const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Answer' });
    await click('Unit', 'checkbox');
    fireEvent.change(screen.getByRole('textbox', { name: 'Which checks? Something else' }), { target: { value: ' Smoke ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'What stays?' }), { target: { value: 'The API.' } });
    expect(screen.getByText('2 of 3 answered')).toBeTruthy();
    expect(send().disabled).toBe(true);
    await click('Large', 'radio');
    // One choice holds one answer: words of the person's own take the choice's place, and a choice theirs.
    fireEvent.change(screen.getByRole('textbox', { name: 'Which size? Something else' }), { target: { value: 'Huge' } });
    expect(screen.getByRole('radio', { name: 'Large' })).toHaveProperty('checked', false);
    await click('Small', 'radio');
    await act(async () => { fireEvent.click(send()); });
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(request, {
      interactionType: 'USER_INPUT', action: 'ANSWER', answers: { 'question-1': ['Unit', 'Smoke'], 'question-2': ['The API.'], 'question-3': ['Small'] }
    }, undefined);
  });

  it('leave only the open ones to the agent, and only where it takes other words than its choices', async () => {
    const options = [{ label: 'New customers', description: '' }, { label: 'Everyone', description: '' }];
    const design = makeQuestionRequest([{ question: 'For whom?', options }, { question: 'Which flow?', options }]);
    const { onRespond } = show([design], { agentDecides: true });
    fireEvent.click(within(screen.getByRole('group', { name: 'For whom?' })).getByRole('radio', { name: 'Everyone' }));
    await click('Decide the rest');
    expect(onRespond.mock.lastCall![1]).toMatchObject({ answers: { 'question-1': ['Everyone'], 'question-2': ['Decide for me'] } });
    document.body.replaceChildren();
    const one = show([makeQuestionRequest([{ question: 'For whom?', options }])], { agentDecides: true });
    await click('Decide for me');
    expect(one.onRespond.mock.lastCall![1]).toMatchObject({ answers: { 'question-1': ['Decide for me'] } });
    document.body.replaceChildren();
    show([makeQuestionRequest([{ question: 'For whom?', options }, { question: 'Which flow?', options, isOther: false }])], { agentDecides: true });
    expect(screen.queryByRole('button', { name: /^Decide/u })).toBeNull();
  });
});

describe('an answer on its way', () => {
  it('that failed can be given again, and the failure\'s own words stay folded away', async () => {
    const onRespond = vi.fn().mockRejectedValueOnce(new Error('Transport failed: internal-request-123')).mockResolvedValue(undefined);
    show([makeInteractionRequest()], { onRespond });
    await click('Yes');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('The answer was not sent. Try again.')).toBeTruthy();
    expect(within(alert).getByText('Transport failed: internal-request-123').closest('details')?.open).toBe(false);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Yes' }).disabled).toBe(false));
    await click('Yes');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('is not given twice after the page was read again', () => {
    show([makeInteractionRequest({ status: 'RESPONDING' })]);
    expect(screen.getByText('Answered. The agent has not confirmed it yet.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Yes' }).disabled).toBe(true);
  });
});

it('asks one thing at a time, the oldest first, and leaves out what was settled', () => {
  show([
    makeInteractionRequest({ id: 'newer', request: { startedAtMs: 0, command: 'npm test' }, requestedAt: '2026-07-19T12:02:00.000Z' }),
    makeInteractionRequest({ id: 'older', request: { startedAtMs: 0, command: 'npm ci' }, requestedAt: '2026-07-19T12:01:00.000Z' }),
    makeInteractionRequest({ id: 'settled', status: 'RESOLVED', requestedAt: '2026-07-19T12:00:00.000Z' })
  ]);
  expect(screen.getAllByRole('region')).toHaveLength(1);
  expect(screen.getByText('npm ci')).toBeTruthy();
  expect(screen.getByText('1 more after this')).toBeTruthy();
});

it('says why no answer can be given now in place of taking one that would be lost', async () => {
  const { onRespond } = show([makeQuestionRequest([{ question: 'Which?', options: [{ label: 'Euro', description: '' }] }])], { unavailable: 'studio-mac is offline' });
  expect(screen.getByText('studio-mac is offline')).toBeTruthy();
  await act(async () => { fireEvent.keyDown(document.body, { key: '1', ctrlKey: true }); });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Euro/u }).disabled).toBe(true);
  expect(onRespond).not.toHaveBeenCalled();
});

it('answers with the field only the question that the card shows', () => {
  const question = makeQuestionRequest([{ question: 'Which?' }]);
  const older = makeInteractionRequest({ id: 'older', requestedAt: new Date(Date.parse(question.requestedAt) - 1_000).toISOString() });
  expect(questionInField([question])?.request.id).toBe(question.id);
  // The card shows the permission, wherever it stands in the list, also while its answer is on its way.
  expect(questionInField([question, older])).toBeUndefined();
  expect(questionInField([question, { ...older, status: 'RESPONDING' }])).toBeUndefined();
});
