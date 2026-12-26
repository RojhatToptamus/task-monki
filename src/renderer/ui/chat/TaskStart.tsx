import type { AttachmentContent, TaskAttachmentRecord } from '../../../shared/attachments';
import type { Task, WorktreeSetup } from '../../../shared/contracts';
import { StepSide, Steps } from '../../parts/steps';
import { Button } from '../../parts/Button';
import { StoredAttachment } from '../../parts/Attachment';
import { ActionError } from '../../parts/Notice';
import { useAction, type ActionState } from '../../parts/useAction';
import { Notice } from '../../parts/Notice';
import { unseen } from '../../parts/piece';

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
    <div className="tm-chat-start">
      <h3 {...unseen}>What this task asks for</h3>
      <div className="tm-chat-start__words">{task.prompt.trim() || task.title}</div>
      {files.length ? (
        <ul className="task-attachments" aria-label="Files">
          {files.map((file) => <StoredAttachment key={file.id} attachment={file} {...(onReadAttachment ? { onRead: () => onReadAttachment(file.id) } : {})} />)}
        </ul>
      ) : null}
      {setup?.setup.status === 'FAILED' ? <FailedSetup {...setup} /> : null}
      {connect ? (
        <div className="tm-chat-start__acts"><span>{connect.note}</span><Button look="main" onPress={connect.onClick}>{connect.label}</Button></div>
      ) : action ? (
        <StepSide.Provider value="end">
          <Steps><Button look="main" state={action.state} busy={action.busyLabel} held={action.reason} disabled={action.disabled} onPress={action.onClick}>{action.label}</Button></Steps>
        </StepSide.Provider>
      ) : null}
      <ActionError error={action?.state.error} />
    </div>
  );
}

/** A worktree's setup that failed holds the first turn: what it printed, running it again, or starting without it. */
function FailedSetup({ setup, onRun }: { setup: WorktreeSetup; onRun?(intent: 'RUN' | 'SKIP'): Promise<void> }) {
  const action = useAction<'RUN' | 'SKIP'>();
  const run = (intent: 'RUN' | 'SKIP') => { if (onRun) void action.run(() => onRun(intent), intent); };
  return (
    <div role="group" aria-label="Setup">
      <Notice>{setup.exitCode !== undefined ? `Setup failed with exit code ${setup.exitCode}.` : 'Setup failed.'}</Notice>
      {setup.log ? <pre className="tm-chat-output" tabIndex={0} aria-label="Setup output">{setup.log}</pre> : null}
      <ActionError error={action.error} />
      {onRun ? (
        <StepSide.Provider value="end">
          <Steps>
            <Button state={action.state('RUN')} busy="Running…" disabled={Boolean(action.running)} onPress={() => run('RUN')}>Run setup again</Button>
            <Button state={action.state('SKIP')} disabled={Boolean(action.running)} onPress={() => run('SKIP')}>Go on without setup</Button>
          </Steps>
        </StepSide.Provider>
      ) : null}
    </div>
  );
}
