import { useState, type RefObject } from 'react';
import type { BotWorkRow } from '../../../shared/bot';
import type { PullRequestMergeMethod } from '../../../shared/pullRequestActions';
import type { HostClient } from '../../api/hostClient';
import { pluralize } from '../../model/formatting';
import { selectLatestPullRequest } from '../../model/selectors';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { List } from '../../parts/List';
import { Presence } from '../../parts/presence';
import { Row } from '../../parts/Row';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { MergePullRequestModal } from '../PullRequestDialogs';
import { useHostTask } from '../useHostTask';

/** Pull requests of one project that wait for the person's merge: one at a time, or all of them in their order with one press. */
export function MergeSeveral({ client, rows, project, onOpenTask, onOneByOne, fallbackFocus }: {
  client: HostClient;
  rows: readonly BotWorkRow[];
  project: string | undefined;
  onOpenTask(taskId: string): void;
  onOneByOne(): void;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const [merging, setMerging] = useState(false);
  const first = rows[0]!;
  // The ways to merge are the project's, so the first one tells them for all.
  const { content } = useHostTask(client, first.taskId);
  const detail = content?.kind === 'FULL' ? content.detail : undefined;
  const pull = detail && selectLatestPullRequest(detail, detail.task);
  const notes = (row: BotWorkRow) => [row.collides && `Conflicts with ${row.collides}`, row.unseen === true ? 'Page not seen' : row.unseen ? `Not seen: ${row.unseen.replace(/\.$/u, '')}` : undefined, row.held].filter(Boolean).join('. ') || undefined;
  const mergeAll = async (method: PullRequestMergeMethod) => {
    await client.ops.mergeReady({ taskIds: rows.map(({ taskId }) => taskId), method });
    setMerging(false);
  };
  return (
    <Card place={project} title={`${pluralize(rows.length, 'pull request')} are ready`} steps={[
      <Button key="all" look="main" disabled={!pull} onPress={() => setMerging(true)}>Merge all…</Button>, <Button key="one" onPress={onOneByOne}>One by one</Button>
    ]}>
      <List label="Ready to merge">{rows.map((row) => <Row key={row.taskId} name={row.title} note={notes(row)} onPress={() => onOpenTask(row.taskId)} />)}</List>
      <Presence>{merging && pull ? (
        <MergePullRequestModal platform={pull.url?.includes('gitlab') ? 'GitLab' : 'GitHub'} noun="pull request" headSha={pull.headRefOid ?? ''} {...(pull.url ? { url: pull.url } : {})} ownBranch={false}
          several={{ count: rows.length, list: <Stack>
            <List label="Order" ordered>{rows.map((row) => <Row key={row.taskId} name={row.title} note={notes(row)} />)}</List>
            <Text role="note">One after the other. It stops at the first that can’t merge.</Text>
          </Stack> }}
          loadOptions={() => client.ops.readPullRequestMergeOptions({ taskId: first.taskId })} fallbackReturnFocusRef={fallbackFocus} onCancel={() => setMerging(false)}
          onSubmit={mergeAll} onBringBase={mergeAll} />
      ) : null}</Presence>
    </Card>
  );
}
