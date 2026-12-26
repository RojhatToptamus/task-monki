import { expect, it } from 'vitest';
import { partitionAgentRecords } from './agentRecords';

it('gives the task, its side chats and the preview their own records, so none shows in another\'s chat', () => {
  const split = partitionAgentRecords({
    chats: [{ id: 'task-1', kind: 'MAIN' }, { id: 'side-1', kind: 'SIDE' }, { id: 'preview-1', kind: 'PREVIEW' }],
    runs: [
      { id: 'work', mode: 'IMPLEMENTATION', status: 'RUNNING' }, { id: 'review', mode: 'REVIEW' },
      { id: 'asked', mode: 'SIDE_QUESTION' }, { id: 'drafted', mode: 'PREVIEW' }
    ],
    items: [{ id: 'i-work', runId: 'work' }, { id: 'i-asked', runId: 'asked' }, { id: 'i-drafted', runId: 'drafted' }],
    messages: [
      { id: 'm-work', chatId: 'task-1', runId: 'work' }, { id: 'm-asked', chatId: 'side-1', runId: 'asked' },
      { id: 'm-drafted', chatId: 'preview-1', runId: 'drafted' },
      // A message that has no turn yet is known by its chat alone.
      { id: 'm-waits', chatId: 'preview-1' }
    ],
    interactions: [{ id: 'q-work', runId: 'work' }, { id: 'q-drafted', runId: 'drafted' }],
    sessions: [{ id: 's-work', role: 'PRIMARY' }, { id: 's-review', role: 'REVIEW' }, { id: 's-asked', role: 'SIDE' }, { id: 's-drafted', role: 'PREVIEW' }],
    plans: [{ id: 'p-drafted', runId: 'drafted' }]
  } as unknown as Parameters<typeof partitionAgentRecords>[0]);
  const ids = Object.fromEntries(Object.entries(split).map(([owner, records]) =>
    [owner, Object.values(records).flatMap((list) => (list as Array<{ id: string }>).map((record) => record.id))]));
  expect(ids).toEqual({
    // The review stays with the task.
    task: ['work', 'review', 'i-work', 'm-work', 'q-work', 's-work', 's-review'],
    side: ['asked', 'i-asked', 'm-asked', 's-asked'],
    preview: ['drafted', 'i-drafted', 'm-drafted', 'm-waits', 'q-drafted', 's-drafted', 'p-drafted']
  });
});
