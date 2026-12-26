import { describe, expect, it, vi } from 'vitest';
import type { AttachmentDraftSnapshot } from '../../../shared/attachments';
import { WritingDesk, type OutgoingMessage, type PlaceKeeper } from './writing';

/** A host that answers each message when the test says so. */
function slowHost() {
  const waits: Array<{ message: OutgoingMessage; stored(): Promise<void>; lost(): Promise<void> }> = [];
  const settled = async () => { for (let turn = 0; turn < 12; turn += 1) await Promise.resolve(); };
  const deliver = (message: OutgoingMessage) => new Promise<void>((resolve, reject) => {
    waits.push({ message, stored: () => { resolve(); return settled(); }, lost: () => { reject(new Error('No answer.')); return settled(); } });
  });
  return { waits, deliver, settled };
}
const place = (keeper: PlaceKeeper = {}) => new WritingDesk().place('chat').follow(keeper);
const notes = () => new File(['words'], 'notes.txt', { type: 'text/plain' });

describe('what a person wrote and sent', () => {
  it('comes back when its answer is lost, and is the same message for as long as nobody changes it', async () => {
    const { waits, deliver, settled } = slowHost();
    const chat = place();
    chat.write('Round per line.');
    void chat.send(deliver);
    expect(chat.read()).toMatchObject({ text: '', sending: [{ text: 'Round per line.' }] });
    await settled();
    await waits[0]!.lost();
    expect(chat.read()).toMatchObject({ text: 'Round per line.', sending: [], error: 'No answer.' });
    void chat.send(deliver);
    await settled();
    expect(waits[1]!.message.id).toBe(waits[0]!.message.id);
    await waits[1]!.lost();
    // With something else to say it is another message, also where only what it is about changed.
    void chat.send(deliver, 'the second finding');
    await settled();
    await waits[2]!.lost();
    chat.write('Round per item.');
    void chat.send(deliver);
    await settled();
    expect(new Set(waits.map(({ message }) => message.id)).size).toBe(3);
  });

  it('comes back before what was sent and written after it, and nothing overtakes it', async () => {
    const { waits, deliver, settled } = slowHost();
    const kept = vi.fn<NonNullable<PlaceKeeper['keep']>>();
    const chat = place({ keep: kept });
    chat.write('First.');
    void chat.send(deliver);
    chat.write('Second.');
    void chat.send(deliver);
    chat.write('Third');
    // A page that is lost now loses none of them.
    expect(kept.mock.lastCall![0].text).toBe('First.\n\nSecond.\n\nThird');
    await settled();
    expect(waits).toHaveLength(1);
    await waits[0]!.lost();
    expect(chat.read()).toMatchObject({ text: 'First.\n\nSecond.\n\nThird', sending: [] });
    expect(waits).toHaveLength(1);
  });

  it('leaves the field once the host shows it after all, without what was written since', async () => {
    const { waits, deliver, settled } = slowHost();
    const chat = place();
    const shown = () => chat.arrived(({ id }) => id === waits.at(-1)!.message.id);
    chat.write('Round per line.');
    void chat.send(deliver);
    await settled();
    await waits[0]!.lost();
    expect(chat.arrived(() => false)).toBe(false);
    expect(shown()).toBe(true);
    expect([chat.read().text, chat.read().error]).toEqual(['', undefined]);
    chat.write('Round per item.');
    void chat.send(deliver);
    chat.write('And test it.');
    await settled();
    await waits[1]!.lost();
    expect(shown()).toBe(true);
    expect(chat.read().text).toBe('And test it.');
  });

  it('takes its files with it, and leaves the files that were added since', async () => {
    const { waits, deliver, settled } = slowHost();
    const staged = vi.fn(async (_input: object) => ({ id: `draft-${staged.mock.calls.length}`, attachments: [], createdAt: '', updatedAt: '' }) as AttachmentDraftSnapshot);
    const keepFiles = vi.fn(async (_draftId: string | undefined) => undefined);
    const chat = place({ keepFiles });
    const add = () => {
      chat.read().files.use({ enabled: true, blocked: false, onStageBatch: staged, onDiscard: async () => undefined });
      chat.read().files.add([notes()]);
    };
    add();
    chat.write('Read this.');
    void chat.send(deliver);
    add();
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    expect(waits[0]!.message.attachmentDraftId).toBe(keepFiles.mock.calls[0]![0]);
    // The host keeps one set of files with a chat: until it has the message, they are the message's.
    expect(keepFiles).toHaveBeenCalledOnce();
    await waits[0]!.stored();
    await vi.waitFor(() => expect(keepFiles).toHaveBeenCalledTimes(2));
    expect(chat.read().files.read().items).toHaveLength(1);
    void chat.send(deliver);
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    await settled();
    expect(waits[1]!.message).toMatchObject({ text: '', attachmentDraftId: keepFiles.mock.lastCall![0] });
  });
});

it('sends a step of the page again as the same message after a lost answer, and as a new one after it was stored', async () => {
  const desk = new WritingDesk();
  const deliver = vi.fn<(id: string, text: string) => Promise<void>>().mockRejectedValueOnce(new Error('No answer.')).mockResolvedValue(undefined);
  let written = 0;
  const press = () => desk.once('task:step', 'fix the checks', () => `The log, copy ${written += 1}`, deliver);
  await expect(press()).rejects.toThrow('No answer.');
  await press();
  await press();
  const [first, second, third] = deliver.mock.calls;
  expect(second).toEqual(first);
  expect(third![0]).not.toBe(first![0]);
});
