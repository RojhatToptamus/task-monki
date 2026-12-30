import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentContent, AttachmentDraftSnapshot } from '../../../shared/attachments';
import { CLAUDE_ID, claudeState, makeModel } from '../../../testSupport/agentCatalog';
import { chatAgents, ChatPageHost, testChatHost } from '../../../testSupport/chatTestKit';
import { TEST_NOW } from '../../../testSupport/rendererRecords';
import { ChatField, type FieldMessage } from './ChatField';
import type { ChatHost, ChatWriting } from './chatHost';

type Props = Partial<React.ComponentProps<typeof ChatField>>;

function renderField(props: Props & { draft?: string; draftFiles?: AttachmentDraftSnapshot } = {}, host: Partial<ChatHost> = {}) {
  const onSend = vi.fn(async (_message: FieldMessage) => undefined);
  const onStop = vi.fn();
  const { draft, draftFiles, ...rest } = props;
  render(
    <ChatPageHost host={testChatHost(host)}>{(kept) => (
      <ChatField host={kept} chatId="task-1" place={kept.place('task-1').follow({ ...(draft ? { text: draft } : {}), ...(draftFiles ? { files: draftFiles } : {}) })} label="Message" placeholder="Write a message" settings={{ runtimeId: 'codex', model: 'gpt-5.5' }} onSettings={() => undefined}
        working={false} choosesWhen={false} agent="Codex" withAccess={false} onSend={onSend} onStop={onStop} {...rest} />
    )}</ChatPageHost>
  );
  return { onSend, onStop };
}
/** The field, which is a combobox while its menu is open. */
const field = () => document.querySelector('textarea')!;
const write = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string, options: object = {}) => act(async () => { fireEvent.keyDown(field(), { key, ...options }); });
const sent = (onSend: ReturnType<typeof renderField>['onSend']) => onSend.mock.calls.map(([message]) => message);

describe('sending by keyboard', () => {
  it.each([
    ['Enter, at the agent\'s next step', {}, { delivery: 'NEXT_STEP', stopFirst: false }],
    ['Command and Enter, after the agent is done', { metaKey: true }, { delivery: 'AFTER_TURN', stopFirst: false }],
    ['Control and Enter, after the agent is done', { ctrlKey: true }, { delivery: 'AFTER_TURN', stopFirst: false }]
  ])('sends with %s, and empties the field at once', async (_name, keys, how) => {
    const { onSend } = renderField({ working: true, choosesWhen: true });
    write('Keep the spaces.');
    await press('Enter', keys);
    expect(sent(onSend)).toEqual([{ id: expect.any(String), text: 'Keep the spaces.', references: [], ...how }]);
    expect(field().value).toBe('');
  });

  it('sends nothing with Shift and Enter, while an input method composes a word, or without words', async () => {
    const { onSend } = renderField();
    await press('Enter');
    write('東京');
    // In an input method, Enter takes the word that it offers.
    await press('Enter', { isComposing: true });
    // A new line is the textarea's own: the key must reach it.
    expect(fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })).toBe(true);
    write('  \n ');
    await press('Enter');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('brings the last words back into an empty field with the arrow up, and never over words that stand there', async () => {
    renderField({ lastWords: 'Round the total.' });
    await press('ArrowUp');
    expect(field().value).toBe('Round the total.');
    write('Something else');
    await press('ArrowUp');
    expect(field().value).toBe('Something else');
  });
});

// An access that asks nobody is never out of sight, and one that asks needs no word.
it('names an access that goes further than asking on its one button, where it is changed too', async () => {
  const settings = { runtimeId: 'codex', model: 'gpt-5.5', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'never', approvalsReviewer: 'user' } as const;
  const onSettings = vi.fn();
  renderField({ withAccess: true, settings, onSettings });
  const button = () => screen.getByRole('button', { name: /^Model: /u });
  expect(button().textContent).toContain('full access');
  fireEvent.click(button());
  fireEvent.click(await screen.findByRole('option', { name: 'Access: Full access' }));
  fireEvent.click(await screen.findByRole('option', { name: /^Ask me/u }));
  expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({ sandbox: 'WORKSPACE_WRITE', approvalPolicy: 'on-request', approvalsReviewer: 'user' }));
  cleanup();
  renderField({ withAccess: true, settings: { ...settings, sandbox: 'WORKSPACE_WRITE', networkAccess: false, approvalPolicy: 'on-request' } });
  expect(button().textContent).not.toContain('sk me');
  expect(button().getAttribute('aria-label')).toContain('access Ask me');
});

it('sends nothing with an access that the model does not offer, and says so before the person writes', async () => {
  const reviewed = { runtimeId: CLAUDE_ID, model: 'haiku-old', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' } as const;
  const agents = { ...chatAgents(), runtimes: [claudeState()], models: [makeModel(CLAUDE_ID, 'haiku-old', { displayName: 'Haiku 4.5', unavailablePresetIds: ['approve-for-me'] })] };
  const { onSend } = renderField({ withAccess: true, settings: reviewed }, { agents });
  expect(screen.getByText('Haiku 4.5 does not offer Approve for me.')).toBeTruthy();
  write('Begin.');
  await press('Enter');
  expect(onSend).not.toHaveBeenCalled();
  expect(field().value).toBe('Begin.');
});

describe('a message that was not stored', () => {
  it('comes back into the field with the reason, and goes out with the next press', async () => {
    const onSend = vi.fn().mockRejectedValueOnce(new Error('The task is being deleted.')).mockResolvedValue(undefined);
    renderField({ onSend });
    write('Keep the spaces.');
    await press('Enter');
    expect(field().value).toBe('Keep the spaces.');
    expect(document.getElementById(field().getAttribute('aria-describedby')!)?.textContent).toBe('The task is being deleted.');
    expect(document.activeElement).toBe(field());
    await press('Enter');
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('comes back before what was written meanwhile, so neither is lost', async () => {
    let refuse: (error: Error) => void = () => undefined;
    renderField({ onSend: () => new Promise((_resolve, reject) => { refuse = reject; }) });
    write('First.');
    await press('Enter');
    write('Second.');
    await act(async () => refuse(new Error('Not stored.')));
    expect(field().value).toBe('First.\n\nSecond.');
  });

  it('waits in the field, with the reason, while nothing can be sent', async () => {
    const { onSend } = renderField({ away: 'studio-mac is offline', draft: 'Keep the spaces.' });
    await press('Enter');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).not.toHaveBeenCalled();
    expect(field().value).toBe('Keep the spaces.');
    expect(screen.getByText('studio-mac is offline')).toBeTruthy();
  });
});

describe('the button', () => {
  it('stops a working agent while the field is empty, and sends once there are words', async () => {
    const { onSend, onStop } = renderField({ working: true, choosesWhen: true });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledOnce();
    write('Also tabs.');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })));
    expect(sent(onSend)).toMatchObject([{ text: 'Also tabs.' }]);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('offers when to send while the agent works, and holds back "now" for a command, which no turn takes', async () => {
    const { onSend } = renderField({ working: true, choosesWhen: true });
    const choose = async (name: RegExp) => {
      fireEvent.keyDown(screen.getByRole('button', { name: 'When to send' }), { key: 'ArrowDown' });
      const item = within(await screen.findByRole('menu', { name: 'When to send' })).getByRole('menuitem', { name });
      await act(async () => fireEvent.click(item));
      return item;
    };
    expect(screen.queryByRole('button', { name: 'When to send' })).toBeNull();
    write('Start over.');
    await choose(/^Stop and send/u);
    write('Then lint.');
    await choose(/^When Codex is done/u);
    write('/compact');
    expect((await choose(/^Send now/u)).getAttribute('aria-disabled')).toBe('true');
    expect(sent(onSend)).toMatchObject([{ text: 'Start over.', stopFirst: true }, { text: 'Then lint.', delivery: 'AFTER_TURN', stopFirst: false }]);
  });
});

describe('the files of a message', () => {
  const chosen = (name: string, type = 'text/plain') => {
    const file = new File(['words'], name, { type });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('words').buffer });
    return file;
  };
  const kept = (names: string[], kind: 'text' | 'image'): AttachmentDraftSnapshot => ({
    id: 'draft-1', createdAt: TEST_NOW, updatedAt: TEST_NOW, attachments: names.map((name, ordinal) => ({
      id: name, draftId: 'draft-1', ordinal, displayName: name, kind, mediaType: kind === 'image' ? 'image/png' : 'text/plain', byteCount: 5, sha256: 'a'.repeat(64), createdAt: TEST_NOW
    }))
  });
  const staging = (overrides: Partial<NonNullable<ChatWriting['files']>> = {}) => ({
    onStageBatch: vi.fn(async (_input: object) => kept([], 'text')), onDiscard: vi.fn(async () => undefined),
    readDraft: vi.fn(async (attachmentId: string, _draftId: string | undefined): Promise<AttachmentContent> => ({
      attachmentId, displayName: attachmentId, kind: attachmentId.endsWith('.png') ? 'image' : 'text', mediaType: attachmentId.endsWith('.png') ? 'image/png' : 'text/plain',
      byteCount: 5, bytes: new Uint8Array(5).buffer
    } as AttachmentContent)),
    ...overrides
  });
  const withFiles = (files: ReturnType<typeof staging>): Partial<ChatHost> => ({ writing: { ...testChatHost().writing, files } });

  it('are staged once and go with the message, however soon it is sent', async () => {
    let stage: () => void = () => undefined;
    const files = staging({ onStageBatch: vi.fn((_input: object) => new Promise<AttachmentDraftSnapshot>((resolve) => { stage = () => resolve(kept(['notes.txt'], 'text')); })) });
    const { onSend } = renderField({}, withFiles(files));
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [chosen('notes.txt')] } });
    write('Read this.');
    await press('Enter');
    // A second press sends no second copy. What is written meanwhile is the next message, without the files.
    await press('Enter');
    write('Then lint.');
    await press('Enter');
    write('And');
    await act(async () => stage());
    await waitFor(() => expect(sent(onSend)).toHaveLength(2));
    expect(sent(onSend)).toMatchObject([{ text: 'Read this.', attachmentDraftId: 'draft-1' }, { text: 'Then lint.' }]);
    expect(sent(onSend)[1]).not.toHaveProperty('attachmentDraftId');
    expect(field().value).toBe('And');
    expect(files.onStageBatch).toHaveBeenCalledOnce();
    // The message holds them now: they are not thrown away under it, and leave the field.
    expect(files.onDiscard).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Files of this message' })).toBeNull());
  });

  it('come back with the chat, read one at a time as the host allows', async () => {
    let reading = 0;
    const read = staging().readDraft;
    const readDraft = vi.fn(async (id: string, _draftId: string | undefined) => {
      if (reading) throw new Error('Too many attachment operations are in progress.');
      reading += 1;
      await new Promise((resolve) => setTimeout(resolve, 1));
      reading -= 1;
      return read(id, 'draft-1');
    });
    renderField({ draftFiles: kept(['one.txt', 'two.txt', 'three.txt'], 'text') }, withFiles(staging({ readDraft })));
    for (const name of ['one.txt', 'two.txt', 'three.txt']) expect(await screen.findByRole('button', { name })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hold a message whose picture the chosen model does not take', async () => {
    const { onSend } = renderField({ draftFiles: kept(['shot.png'], 'image') }, withFiles(staging()));
    expect(await screen.findByRole('button', { name: 'Preview shot.png' })).toBeTruthy();
    await press('Enter');
    expect(onSend).not.toHaveBeenCalled();
    expect((await screen.findByRole('alert')).textContent).toMatch(/image/iu);
  });

  it('may be pictures where the agent runs on its own default model, which the chat does not name', async () => {
    const seeing = { ...makeModel('codex', 'gpt-5.5', { isDefault: true }), inputModalities: ['text', 'image'] };
    const { onSend } = renderField({ settings: { runtimeId: 'codex' }, draftFiles: kept(['shot.png'], 'image') }, { ...withFiles(staging()), agents: { ...chatAgents(), models: [seeing] } });
    expect(await screen.findByRole('button', { name: 'Preview shot.png' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await press('Enter');
    expect(sent(onSend)).toMatchObject([{ attachmentDraftId: 'draft-1' }]);
  });
});

describe('the menus of / and @', () => {
  const suggest: ChatHost['suggest'] = {
    commands: async () => [{ name: 'clear', own: true, description: 'Start with an empty memory' }, { name: 'review' }, { name: 'preview', description: 'Show it' }],
    files: async (query) => ['src/parser.ts', 'src/parser.test.ts'].filter((path) => path.includes(query)),
    chats: async (query) => [{ chatId: 'task-2', title: 'Tax parser' }].filter((chat) => chat.title.includes(query))
  };
  const options = async () => {
    // The field takes its keys to the menu once it names it.
    await waitFor(() => expect(field().getAttribute('role')).toBe('combobox'));
    return screen.getAllByRole('option').map((option) => [option.textContent, option.getAttribute('aria-selected')]);
  };
  /** The option the field names as its own, which is what a screen reader says while the focus stays in the field. */
  const active = () => document.getElementById(field().getAttribute('aria-activedescendant') ?? '')?.textContent;

  it('finds a command by its first letters, puts it into the field with Enter, and sends nothing yet', async () => {
    const { onSend } = renderField({}, { suggest });
    write('/view');
    expect(await options()).toEqual([['Review/review', 'true'], ['Show it/preview', 'false']]);
    write('/pre');
    await waitFor(async () => expect(await options()).toEqual([['Show it/preview', 'true']]));
    write('/re');
    // Those that begin with the letters stand first.
    await waitFor(() => expect(active()).toBe('Review/review'));
    await press('ArrowDown');
    expect(active()).toBe('Show it/preview');
    await press('ArrowDown');
    await press('Enter');
    expect(field().value).toBe('/review ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('points at the same file again when the message could not be sent', async () => {
    const onSend = vi.fn(async (_message: FieldMessage) => undefined);
    onSend.mockRejectedValueOnce(new Error('The runner is away.'));
    renderField({ onSend } as Props, { suggest });
    write('@parser.test');
    await options();
    await press('Enter');
    expect(field().value).toContain('src/parser.test.ts');
    await press('Enter');
    expect(field().value).toContain('src/parser.test.ts');
    await press('Enter');
    const [first, second] = sent(onSend);
    expect(first!.references).toHaveLength(1);
    expect(second!.references).toEqual(first!.references);
  });

  it('names a command whose description is written for the agent by its own name, without its package', async () => {
    renderField({}, { suggest: { ...suggest, commands: async () => [
      { name: 'release-notes', description: 'Collect every commit since the last tag, and write the notes from them.' }, { name: 'draw:draw-code-connect' }, { name: 'app-69fb9378663481919a68e8a2109644e5:find-people' }
    ] } });
    write('/');
    expect(await options()).toEqual([['Release notes/release-notes', 'true'], ['Code connect/draw:draw-code-connect', 'false'], ['Find people/find-people', 'false']]);
  });

  it('runs the app\'s own command without sending it to the agent', async () => {
    const onOwnCommand = vi.fn();
    const { onSend } = renderField({ onOwnCommand }, { suggest });
    write('/cl');
    await options();
    // The words that stand after it stay for the next message.
    write('/cl and round per line');
    field().setSelectionRange(3, 3);
    fireEvent.select(field());
    await options();
    await press('Enter');
    expect(onOwnCommand).toHaveBeenCalledExactlyOnceWith('clear');
    expect(field().value).toBe('and round per line');
    expect(onSend).not.toHaveBeenCalled();
  });

  // '/c' offers /clear first, which would empty the agent's memory.
  it('chooses nothing with Enter while what shows was found for other letters', async () => {
    const answers: Array<() => void> = [];
    const commands = vi.fn(() => new Promise<Array<{ name: string; own?: true }>>((resolve) => { answers.push(() => resolve([{ name: 'clear', own: true }, { name: 'compact' }])); }));
    const onOwnCommand = vi.fn();
    const { onSend } = renderField({ onOwnCommand }, { suggest: { ...suggest, commands } });
    write('/c');
    await act(async () => answers.at(-1)!());
    expect(await options()).toEqual([['Clear/clear', 'true'], ['Compact/compact', 'false']]);
    write('/compact');
    await press('Enter');
    expect(field().value).toBe('/compact');
    await act(async () => answers.at(-1)!());
    await press('Enter');
    expect(field().value).toBe('/compact ');
    expect(onOwnCommand).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('points at files and chats, and sends only those that the message still names', async () => {
    const { onSend } = renderField({}, { suggest });
    write('See @parser.t');
    await options();
    await press('Tab');
    expect(field().value).toBe('See @src/parser.ts ');
    write('See @src/parser.ts and @Tax');
    await waitFor(async () => expect(await options()).toEqual([['Tax parser', 'true']]));
    await press('Enter');
    expect(field().value).toBe('See @src/parser.ts and @Tax parser ');
    write('See @Tax parser ');
    await press('Enter');
    expect(sent(onSend)).toMatchObject([{ references: [{ kind: 'CHAT', chatId: 'task-2', title: 'Tax parser' }] }]);
  });

  it('searches once when the person stops for a moment, not at every letter', async () => {
    const files = vi.fn(suggest.files);
    renderField({}, { suggest: { ...suggest, files } });
    for (const text of ['@p', '@pa', '@par']) {
      write(text);
      fireEvent.select(field());
    }
    await options();
    expect(files.mock.calls).toEqual([['par']]);
  });

  it('closes on Escape and leaves the words, and stays closed for a slash inside a sentence', async () => {
    const outer = vi.fn();
    renderField({}, { suggest });
    window.addEventListener('keydown', outer);
    write('@parser');
    await options();
    await press('Escape');
    window.removeEventListener('keydown', outer);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field().value).toBe('@parser');
    // A panel around the chat must not close with the menu.
    expect(outer).not.toHaveBeenCalled();
    write('either /or');
    await act(async () => undefined);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
