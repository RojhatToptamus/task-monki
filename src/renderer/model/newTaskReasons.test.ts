import { describe, expect, it } from 'vitest';
import { localBlock, type LocalCreationState } from './newTaskReasons';

const settled: LocalCreationState = { repositoryChosen: true, refining: false, models: 'idle', agentChosen: true, modelSettled: true, attachments: 'idle' };

describe('why This computer\'s Create task waits', () => {
  it('names each thing that holds it, the text first, and nothing once it can go', () => {
    const text = { title: 'Sync badge', prompt: 'add a sync badge' };
    expect(localBlock(text, settled)).toBeUndefined();
    expect(localBlock({ ...text, title: ' ' }, { ...settled, models: 'loading' })).toBe('Needs a title');
    const held: Array<[Partial<LocalCreationState>, string]> = [
      [{ repositoryChosen: false }, 'Choose a repository'],
      [{ refining: true }, 'Refining…'],
      [{ models: 'loading' }, 'Loading models…'],
      [{ models: 'failed' }, 'Models could not be loaded'],
      [{ agentChosen: false }, 'Choose an agent'],
      [{ modelSettled: false }, 'Choose a model'],
      [{ attachments: 'busy' }, 'Adding files…'],
      [{ attachments: 'failed' }, 'Remove the files that failed'],
      [{ attachments: 'refused' }, 'Remove attachments first']
    ];
    for (const [change, reason] of held) expect(localBlock(text, { ...settled, ...change })).toBe(reason);
    // An issue's task has no text of its own to check.
    expect(localBlock(undefined, { ...settled, modelSettled: false })).toBe('Choose a model');
  });
});
