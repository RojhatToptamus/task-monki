import type { OpenTargetRef } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import type { FileReference } from '../../model/chat/markdownLinks';
import { editorFor } from '../openApps';

/** Opens a file that an answer names in the person's own editor, at the line the answer gave. */
export async function openChatFile(client: HostClient, place: { taskId: string; worktreeId: string; folder: string }, file: FileReference): Promise<void> {
  const relativePath = file.path.startsWith(`${place.folder}/`) ? file.path.slice(place.folder.length + 1) : file.path;
  await openTarget(client, { type: 'worktreeFile', worktreeId: place.worktreeId, taskId: place.taskId, relativePath, ...(file.line ? { line: file.line } : {}) }, 'This file is not in the worktree any more.');
}

/** Opens a file of a project the same way, as it is in the project's own folder. */
export function openProjectFile(client: HostClient, repositoryId: string, relativePath: string): Promise<void> {
  return openTarget(client, { type: 'repository', repositoryId, relativePath }, 'This file is not in the folder of the project.');
}

async function openTarget(client: HostClient, target: OpenTargetRef, gone: string): Promise<void> {
  const inspection = await client.ops.inspectOpenTarget({ target });
  if (!inspection.canOpen) throw new Error(inspection.disabledReason ?? gone);
  const result = await client.ops.executeOpenTargetAction({ target, action: 'open', appId: editorFor(inspection) });
  if (!result.ok) throw new Error(result.message ?? 'The file could not be opened.');
}
