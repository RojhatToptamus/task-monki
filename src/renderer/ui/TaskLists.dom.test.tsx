import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Board, WorkflowPhase } from '../../shared/contracts';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { makeTaskRecord } from '../../testSupport/rendererRecords';
import { boardTasks } from '../model/taskList';
import { TaskBoard } from './TaskLists';

const task = (id: string, workflowPhase: WorkflowPhase, agentRun: 'COMPLETED' | 'RUNNING' = 'COMPLETED') => {
  const record = makeTaskRecord({ id, title: id, workflowPhase });
  return { ...record, projection: { ...record.projection, agentRun } };
};
const done = () => screen.getByRole('region', { name: 'Done' });
const cards = () => within(done()).queryAllByRole('button', { name: /^Open /u }).map((card) => card.getAttribute('aria-label'));

function show(tasks: ReturnType<typeof task>[], onArchiveAll = vi.fn(async () => undefined), board?: Board) {
  const host = testHost({});
  const page = (list: ReturnType<typeof task>[]) => (
    <TaskBoard items={boardTasks({ local: list })} taskTitles={new Map()} onSelect={() => undefined} {...(board ? { board } : {})}
      local={{ host, repositories: [], onArchive: () => undefined, onRequestDelete: () => undefined, onArchiveAll }} />
  );
  const view = renderWithHost(host)(page(tasks));
  return { onArchiveAll, read: (list: ReturnType<typeof task>[]) => view.rerender(page(list)) };
}

it('sends every finished task to the archive with one press, but one that an agent works on, and shows again what could not go', async () => {
  let settle!: () => void;
  const { onArchiveAll, read } = show([task('First', 'DONE'), task('Second', 'CANCELED'), task('Third', 'DONE', 'RUNNING'), task('Open', 'REVIEW')],
    vi.fn(() => new Promise<undefined>((resolve) => { settle = () => resolve(undefined); })));
  fireEvent.click(within(done()).getByRole('button', { name: 'Archive all' }));
  expect(onArchiveAll).toHaveBeenCalledExactlyOnceWith(['First', 'Second'], 1);
  expect(cards()).toEqual(['Open Third']);
  // The host kept one of them where it was.
  read([task('First', 'ARCHIVED'), task('Second', 'CANCELED'), task('Third', 'DONE', 'RUNNING'), task('Open', 'REVIEW')]);
  await act(async () => settle());
  expect(cards().sort()).toEqual(['Open Second', 'Open Third']);
});

it('keeps archived tasks out of the column until the person opens them, or a saved view asks for them', () => {
  const all = [task('Kept', 'DONE'), task('Old', 'ARCHIVED')];
  show(all);
  expect(cards()).toEqual(['Open Kept']);
  // One finished task has the step in its own menu.
  expect(within(done()).queryByRole('button', { name: 'Archive all' })).toBeNull();
  fireEvent.click(within(done()).getByText('Archived'));
  expect(cards()).toEqual(['Open Kept', 'Open Old']);
});

it('shows archived tasks among the others in a saved view that names them', () => {
  show([task('Old', 'ARCHIVED')], undefined, { workflowPhases: ['ARCHIVED'], repositoryIds: [], locations: [] } as unknown as Board);
  expect(cards()).toEqual(['Open Old']);
});
