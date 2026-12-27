/** How the names of a task's own branches begin. */
export function taskBranchPrefix(taskId: string): string {
  return `task-monki/task-${taskId.slice(0, 8)}-`;
}
