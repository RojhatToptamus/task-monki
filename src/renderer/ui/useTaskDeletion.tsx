import { useRef, useState, type RefObject } from 'react';
import type { DeleteTaskResult, TaskDetailSnapshot } from '../../shared/contracts';
import type { RendererOperations } from '../../shared/host/operations';
import type { TaskDetailRead } from '../../shared/taskDetailPage';
import { selectCurrentWorktree, selectLatestGitSnapshot } from '../model/selectors';
import { DeleteTaskModal } from './AppOverlays';
import { useNotify } from './NotifyContext';

/** This computer answers its owner with the full page, never the safe view a hub gives a teammate. */
function fullDetail(read: TaskDetailRead): TaskDetailSnapshot {
  if (read.kind !== 'FULL') throw new Error('The local host answered with a teammate\'s view of its own task.');
  return read.detail;
}

/**
 * Deleting a task on This computer, from its card or its page: the evidence its dialog shows (its
 * worktree and the latest capture of it), the dialog, and the deletion. `onDeleted` is what the
 * caller does once it is gone. The dialog says why a deletion failed; `onError` says why its evidence could not be read.
 */
export function useTaskDeletion(ops: RendererOperations, options: {
  onDeleted(taskId: string): Promise<void>;
  onError(caught: unknown, fallback: string): void;
  /** Wraps the deletion, as the caller tracks its own steps in flight. */
  track?<T>(work: () => Promise<T>): Promise<T>;
}) {
  const notify = useNotify();
  const [candidate, setCandidate] = useState<{ taskId: string; detail?: TaskDetailSnapshot }>();
  const generation = useRef(0);
  const request = async (taskId: string) => {
    const current = ++generation.current;
    setCandidate({ taskId });
    try {
      // The newest page holds the worktree and its latest capture, which the dialog reads.
      const detail = fullDetail(await ops.getTaskDetail({ taskId }));
      if (current === generation.current) setCandidate({ taskId, detail });
    } catch (caught) {
      if (current !== generation.current) return;
      setCandidate(undefined);
      options.onError(caught, 'Could not load deletion evidence.');
    }
  };
  const remove = async (taskId: string, removeWorktree: boolean): Promise<DeleteTaskResult> => {
    const work = () => ops.deleteTask({ taskId, removeWorktree });
    const deleted = await (options.track ? options.track(work) : work());
    setCandidate(undefined);
    notify(deleted.removedWorktree ? 'Task and local worktree deleted.' : 'Task deleted.', 'success');
    await options.onDeleted(taskId);
    return deleted;
  };
  const detail = candidate?.detail;
  return {
    request,
    /** The dialog, while one is open. */
    open: Boolean(detail),
    dialog: (fallbackReturnFocusRef: RefObject<HTMLElement | null>) => (detail ? (
      <DeleteTaskModal
        task={detail.task}
        worktree={selectCurrentWorktree(detail, detail.task)}
        gitSnapshot={selectLatestGitSnapshot(detail, detail.task)}
        onCancel={() => {
          generation.current += 1;
          setCandidate(undefined);
        }}
        onConfirm={(removeWorktree) => remove(detail.task.id, removeWorktree)}
        fallbackReturnFocusRef={fallbackReturnFocusRef}
      />
    ) : null)
  };
}
