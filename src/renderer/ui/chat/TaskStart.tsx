import type { AttachmentContent, TaskAttachmentRecord } from '../../../shared/attachments';
import type { Task, WorktreeSetup } from '../../../shared/contracts';
import { StoredAttachmentChip } from '../AttachmentChip';
import { ActionError, BusyButton, useAction, type ActionState } from '../useAction';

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
export function TaskStart({ task, attachments, from, setup, connect, action, onReadAttachment }: {
  task: Pick<Task, 'title' | 'prompt' | 'initialAttachmentIds'>;
  attachments: readonly TaskAttachmentRecord[];
  /** The chat this one was branched from. */
  from?: string;
  setup?: { setup: WorktreeSetup; onRun?(intent: 'RUN' | 'SKIP'): Promise<void> };
  /** An agent that cannot run yet is connected first. */
  connect?: { label: string; note?: string; onClick(): void };
  action?: TaskStartAction;
  onReadAttachment?(id: string): Promise<AttachmentContent>;
}) {
  const files = attachments.filter((file) => task.initialAttachmentIds?.includes(file.id));
  if (from) return <p className="tm-chat-note">This chat goes on from an answer in {from}, with its own branch and files.</p>;
  return (
    <div className="tm-chat-start">
      <h3 className="tm-visually-hidden">What this task asks for</h3>
      <div className="tm-chat-start__words">{task.prompt.trim() || task.title}</div>
      {files.length ? (
        <ul className="task-attachments" aria-label="Files">
          {files.map((file) => <StoredAttachmentChip key={file.id} attachment={file} {...(onReadAttachment ? { onRead: () => onReadAttachment(file.id) } : {})} />)}
        </ul>
      ) : null}
      {setup?.setup.status === 'FAILED' ? <FailedSetup {...setup} /> : null}
      {connect ? (
        <div className="tm-chat-start__acts"><span>{connect.note}</span><button type="button" className="primary-button button--sm" onClick={connect.onClick}>{connect.label}</button></div>
      ) : action ? (
        <div className="tm-chat-start__acts">
          {action.reason ? <span>{action.reason}</span> : null}
          <BusyButton className="primary-button button--sm" state={action.state} label={action.label} busyLabel={action.busyLabel} disabled={action.disabled} onClick={action.onClick} />
        </div>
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
      <p className="tm-error">{setup.exitCode !== undefined ? `Setup failed with exit code ${setup.exitCode}.` : 'Setup failed.'}</p>
      {setup.log ? <pre className="tm-chat-output" tabIndex={0} aria-label="Setup output">{setup.log}</pre> : null}
      <ActionError error={action.error} />
      {onRun ? (
        <div className="tm-chat-start__acts">
          <BusyButton className="ghost-button button--sm" state={action.state('SKIP')} label="Go on without setup" disabled={Boolean(action.running)} onClick={() => run('SKIP')} />
          <BusyButton className="outline-button button--sm" state={action.state('RUN')} label="Run setup again" busyLabel="Running…" disabled={Boolean(action.running)} onClick={() => run('RUN')} />
        </div>
      ) : null}
    </div>
  );
}
