import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mainChat, type Chat } from '../../../shared/chat';
import { acpCapabilities, ANTIGRAVITY_ACP_PROFILE } from '../../../core/agent/acp/AcpRuntimeProfiles';
import { makeModel, makeRuntimeState } from '../../../testSupport/agentCatalog';
import { chatAgents, ChatPageHost, testChatHost, type TestChatHost } from '../../../testSupport/chatTestKit';
import { makeAgentItemRecord, makeChatMessage, makeChatRecords, makeRunRecord, makeTaskRecord } from '../../../testSupport/rendererRecords';
import type { ChatRecords } from '../../model/chat/chatThread';
import { DockedSidePanel, FloatingSidePanel } from '../TaskSidePanel';
import { SideChat } from './SideChat';

const task = makeTaskRecord();
const side = (id: string, title: string, minute: number): Chat =>
  ({ ...mainChat(task), id, kind: 'SIDE', title, createdAt: `2026-07-19T12:0${minute}:00.000Z` });

/** A task's page with a side chat beside it, docked or over the page. */
function Page({ detail = makeChatRecords(), host = testChatHost(), chatId = 'side-1', open = true, floating = false, onClose = () => undefined, onChat, answerStep }: {
  detail?: ChatRecords; host?: TestChatHost; chatId?: string; open?: boolean; floating?: boolean; onClose?(): void; onChat?(id?: string): void; answerStep?(answer: string): React.ReactNode;
}) {
  return (
    <ChatPageHost host={host}>{(kept) => {
      const panel = <SideChat detail={detail} host={kept} chatId={chatId} docked={!floating} onClose={onClose} {...(onChat ? { onChat } : {})} {...(answerStep ? { answerStep } : {})} />;
      return (
        <div className="tm-canvas__content">
          <main className="tm-detail">
            <button type="button">Page action</button>
            {open && floating ? <FloatingSidePanel>{panel}</FloatingSidePanel> : null}
          </main>
          {open && !floating ? <DockedSidePanel width={380} maxWidth={560} onWidthChange={() => undefined} label="Side chat">{panel}</DockedSidePanel> : null}
        </div>
      );
    }}</ChatPageHost>
  );
}
const field = () => screen.getByRole('textbox', { name: 'Message in the side chat' });

describe('a side chat over the page', () => {
  it('takes the page from its head, gives it back on Escape before closing, and starts collapsed when reopened', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Page onClose={onClose} />);
    const panel = screen.getByRole('complementary', { name: 'Side chat' });

    const expand = screen.getByRole('button', { name: 'Expand side chat' });
    expand.focus();
    fireEvent.click(expand);
    // The sheet, which lays the page out, carries the state; a sheet over the page is not resized.
    expect(panel.closest('.tm-side-sheet')?.hasAttribute('data-expanded')).toBe(true);
    expect(screen.queryByRole('separator', { name: 'Resize Side chat' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Collapse side chat' }));

    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('separator', { name: 'Resize Side chat' })).toBeTruthy();

    // The chord works from the field while typing, both ways.
    fireEvent.keyDown(field(), { key: 'F', metaKey: true, shiftKey: true });
    expect(screen.getByRole('button', { name: 'Collapse side chat' })).toBeTruthy();
    fireEvent.keyDown(field(), { key: 'Escape' });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Expand side chat' }));
    rerender(<Page open={false} onClose={onClose} />);
    rerender(<Page onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Expand side chat' })).toBeTruthy();
  });

  it('floating over a narrow page, collapses on Escape from anywhere before it closes', () => {
    const onClose = vi.fn();
    render(<Page floating onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand side chat' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([['docked', false], ['floating', true]])('%s, Escape leaves the change of a waiting message first and closes nothing', (_name, floating) => {
    const onClose = vi.fn();
    const host = testChatHost();
    const detail = makeChatRecords({
      chats: [mainChat(task), { ...side('side-1', 'Rounding', 1), pause: { cause: 'STOPPED', at: task.createdAt } }],
      chatMessages: [makeChatMessage({ chatId: 'side-1', state: 'WAITING', held: true, text: 'And per day?' })]
    });
    render(<Page detail={detail} host={host} floating={floating} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(field()).toHaveProperty('value', 'And per day?');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field()).toHaveProperty('value', '');
    expect(host.writing.hold).toHaveBeenLastCalledWith({ id: 'message-1', editing: false });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('the side chats of a task', () => {
  it('begins one with its first message, with the main chat\'s agent', async () => {
    const host = testChatHost();
    render(<Page host={host} />);
    fireEvent.change(field(), { target: { value: 'Why a map?' } });
    await act(async () => fireEvent.keyDown(field(), { key: 'Enter' }));
    expect(host.writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      chatId: 'side-1', side: 'SIDE', text: 'Why a map?', settings: expect.objectContaining({ runtimeId: 'codex' })
    }));
  });

  it('begins with an agent that can answer, where the task\'s own agent only works on tasks', async () => {
    const agents = chatAgents();
    const tasksOnly = makeRuntimeState(ANTIGRAVITY_ACP_PROFILE.descriptor, acpCapabilities(ANTIGRAVITY_ACP_PROFILE));
    const host = testChatHost({ agents: { ...agents, runtimes: [...agents.runtimes, tasksOnly], models: [...agents.models, makeModel(tasksOnly.preflight.runtime.id, 'gemini', { displayName: 'Gemini' })] } });
    const own = makeTaskRecord({ runtimeId: tasksOnly.preflight.runtime.id, agentSettings: { runtimeId: tasksOnly.preflight.runtime.id, model: 'gemini' } });
    render(<Page host={host} detail={makeChatRecords({ task: own, chats: [mainChat(own)] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model: GPT-5.5 in Codex' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['GPT-5.5', 'Opus']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.change(field(), { target: { value: 'Why a map?' } });
    await act(async () => fireEvent.keyDown(field(), { key: 'Enter' }));
    expect(host.writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ settings: expect.objectContaining({ runtimeId: 'codex', model: 'gpt-5.5' }) }));
  });

  it('takes no files where its host has no place for them: long words that are pasted stay words', () => {
    const files = { onStageBatch: vi.fn(), onDiscard: vi.fn(), readDraft: vi.fn() };
    const paste = (host: TestChatHost) => {
      const view = render(<Page host={host} />);
      const taken = !fireEvent.paste(field(), { clipboardData: { getData: () => 'word '.repeat(1_000), files: [], items: [], types: [] } });
      view.unmount();
      return taken;
    };
    const { writing } = testChatHost();
    expect(paste(testChatHost({ writing: { ...writing, files } }))).toBe(false);
    expect(paste(testChatHost({ writing: { ...writing, files: { ...files, inSideChats: true } } }))).toBe(true);
  });

  it('goes between them from the head, and after deleting one shows the next', async () => {
    const host = testChatHost();
    const onChat = vi.fn();
    const chats = [mainChat(task), side('side-1', 'Rounding', 1), side('side-2', 'Naming', 2)];
    const runs = [makeRunRecord({ id: 'asked', mode: 'SIDE_QUESTION', chatId: 'side-2' })];
    render(<Page detail={makeChatRecords({ chats, runs })} host={host} onChat={onChat} />);
    const open = async () => {
      fireEvent.keyDown(screen.getByRole('button', { name: 'Side chats' }), { key: 'ArrowDown' });
      return within(await screen.findByRole('menu', { name: 'Side chats' }));
    };
    const menu = await open();
    // The newest first, the one that shows marked, and the one whose agent works named so.
    expect(menu.getAllByRole('menuitemradio').map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([['NamingWorks', 'false'], ['Rounding', 'true']]);
    fireEvent.click(menu.getAllByRole('menuitemradio')[0]!);
    expect(onChat).toHaveBeenLastCalledWith('side-2');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click((await open()).getByRole('menuitem', { name: 'Delete this side chat' }));
    expect(onChat).toHaveBeenLastCalledWith('side-2');
    expect(host.removeChat).toHaveBeenCalledExactlyOnceWith('side-1');
  });

  it('offers its answer to the main chat', () => {
    const answerStep = vi.fn((answer: string) => <button type="button">Add {answer.length} letters</button>);
    render(<Page answerStep={answerStep} detail={makeChatRecords({
      chats: [mainChat(task), side('side-1', 'Rounding', 1)],
      runs: [makeRunRecord({ mode: 'SIDE_QUESTION', chatId: 'side-1', status: 'COMPLETED' })],
      agentItems: [makeAgentItemRecord({ payload: { text: 'Per day.' } })],
      chatMessages: [makeChatMessage({ chatId: 'side-1', runId: 'run-1' })]
    })} />);
    expect(screen.getByRole('button', { name: 'Add 8 letters' })).toBeTruthy();
    // It reads and answers: it never goes back, changes files or branches.
    expect(screen.queryByRole('button', { name: 'Edit and go back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Branch into a new task' })).toBeNull();
  });
});
