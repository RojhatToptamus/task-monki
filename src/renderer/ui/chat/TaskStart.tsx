import type { AttachmentContent, TaskAttachmentRecord } from '../../../shared/attachments';
import type { Task, WorktreeSetup } from '../../../shared/contracts';
import { Steps } from '../../parts/steps';
import { Button } from '../../parts/Button';
import { Attachments, StoredAttachment } from '../../parts/Attachment';
import { Bubble } from '../../parts/Bubble';
import { Stack } from '../../parts/Stack';
import { ActionError } from '../../parts/Notice';
import { SetupQuestion } from './WorktreeSetup';
import type { ActionState } from '../../parts/useAction';

export interface TaskStartAction {
  label: string;
  busyLabel: string;
  disabled: boolean;
  /** Why it waits. */
  reason?: string;
  state: ActionState;
  onClick(): void;
}

/**
 * A task's chat before its first message: what was asked when the task was made, and the button that
 * sends it. The field below takes other words just as well.
 */
export function TaskStart({ task, attachments, setup, connect, action, onReadAttachment }: {
  task: Pick<Task, 'title' | 'prompt' | 'initialAttachmentIds'>;
  attachments: readonly TaskAttachmentRecord[];
  setup?: { setup: WorktreeSetup; onRun?(intent: 'RUN' | 'SKIP'): Promise<void> };
  /** An agent that cannot run yet is connected first. */
  connect?: { label: string; note?: string; onClick(): void };
  action?: TaskStartAction;
  onReadAttachment?(id: string): Promise<AttachmentContent>;
}) {
  const files = attachments.filter((file) => task.initialAttachmentIds?.includes(file.id));
  return (
    <Stack>
      <Bubble files={files.length ? (
        <Attachments label="Files">
          {files.map((file) => <StoredAttachment key={file.id} attachment={file} {...(onReadAttachment ? { onRead: () => onReadAttachment(file.id) } : {})} />)}
        </Attachments>
      ) : null}>{task.prompt.trim() || task.title}</Bubble>
      {setup?.setup.status === 'FAILED' ? <SetupQuestion {...setup} /> : null}
      {connect ? <Steps note={connect.note}><Button look="main" onPress={connect.onClick}>{connect.label}</Button></Steps>
        : action ? <Steps><Button look="main" state={action.state} busy={action.busyLabel} held={action.reason} disabled={action.disabled} onPress={action.onClick}>{action.label}</Button></Steps> : null}
      <ActionError error={action?.state.error} />
    </Stack>
  );
}
