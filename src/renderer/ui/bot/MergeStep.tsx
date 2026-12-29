import { useRef, useState, type RefObject } from 'react';
import type { HostClient } from '../../api/hostClient';
import { selectLatestPullRequest } from '../../model/selectors';
import { Button } from '../../parts/Button';
import { Presence } from '../../parts/presence';
import { MergePullRequestModal } from '../PullRequestDialogs';
import { useHostTask } from '../useHostTask';

/** The merge of a finished task, from wherever a bot shows it: the app's own dialog says what goes in. */
export function MergeStep({ client, taskId, look = 'plain', alone, fallbackFocus }: { client: HostClient; taskId: string; look?: 'main' | 'plain'; /** Its branch is not the app's own, so the app brings nothing into it. */ alone?: true; fallbackFocus?: RefObject<HTMLElement | null> | undefined }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button look={look} onPress={() => setOpen(true)}>Merge…</Button>
    <Presence>{open ? <MergeDialog client={client} taskId={taskId} alone={alone} fallbackFocus={fallbackFocus} onClose={() => setOpen(false)} /> : null}</Presence>
  </>;
}

function MergeDialog({ client, taskId, alone, fallbackFocus, onClose }: { client: HostClient; taskId: string; alone: true | undefined; fallbackFocus: RefObject<HTMLElement | null> | undefined; onClose(): void }) {
  const { content } = useHostTask(client, taskId);
  const nowhere = useRef<HTMLElement>(null);
  const detail = content?.kind === 'FULL' ? content.detail : undefined;
  const pull = detail && selectLatestPullRequest(detail, detail.task);
  if (!detail || !pull) return null;
  return (
    <MergePullRequestModal platform={pull.url?.includes('gitlab') ? 'GitLab' : 'GitHub'} noun="pull request" headSha={pull.headRefOid ?? ''} {...(pull.url ? { url: pull.url } : {})} ownBranch={detail.task.remoteSource?.kind !== 'PULL_REQUEST'}
      loadOptions={() => client.ops.readPullRequestMergeOptions({ taskId })} fallbackReturnFocusRef={fallbackFocus ?? nowhere} onCancel={onClose}
      onSubmit={async (method, deleteBranch) => {
        await client.ops.mergePullRequest({ taskId, method, expectedHeadSha: pull.headRefOid ?? '', deleteBranch });
        onClose();
      }}
      {...(alone ? {} : { onBringBase: async (method) => {
        await client.ops.mergeReady({ taskIds: [taskId], method });
        onClose();
      } })} />
  );
}
