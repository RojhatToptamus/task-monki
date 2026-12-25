import { useMemo, useState, type RefObject } from 'react';
import { CornerDownLeft, CornerUpLeft, X } from 'lucide-react';
import type { AgentModel, AgentRuntimeState, AskSubject, SideQuestionModelChoice } from '../../shared/contracts';
import { effectiveConnectionId, type ConnectionSummary } from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { resolveReasoningEffort } from '../model/agentExecutionSettings';
import { connectionRuntimeState } from '../model/connections';
import type { AgentConversationRecords } from '../model/agentRecords';
import { runtimeExecutionUnavailableReason } from '../model/runtimeReadiness';
import { AgentModelSelector } from './AgentModelSelector';
import { isActiveRunStatus } from '../model/agentSession';
import { askPlaceholder, askSubjectLabel, sideQuestionFollowUp, sideQuestionSnapshotNote, sideThreadQuestions, type AskSubjectNames } from '../model/sideQuestions';
import { canStopTaskRun } from '../model/runProgress';
import { ConversationPanel } from './ConversationPanel';
import { Tooltip } from './Tooltip';
import { OutboxMessages, useOutbox } from './outbox';
import { Turn, UnattachedMessages, unattachedInstructions, useSessionTurns, WorkingLine } from './SessionTurns';

export interface AskConversation {
  records: AgentConversationRecords;
  /** Where a new thread's model starts: the Settings default for Ask. */
  defaultModel?: SideQuestionModelChoice;
  ask(input: { threadId: string; text: string; messageId: string; model?: SideQuestionModelChoice; subject?: AskSubject }): Promise<void>;
  stop(runId: string): Promise<void>;
  /** Ends the thread: its read-only snapshot is removed; its runs stay in Debug. */
  end(threadId: string): Promise<void>;
  readArtifact?(id: string): Promise<string>;
  /** The host answers on its own runtime and model, so the panel offers no choice: a runner's operator's. */
  hostChooses?: boolean;
  /** Why asking and stopping wait: the runner is away. */
  held?: string;
}

/**
 * Ask: questions about the task, answered by a fresh read-only session on the model
 * chosen here, the task's own by default, so the implementation keeps working. A
 * question can be about a finding, lines or a file of the diff, an intent of the
 * walkthrough, or a discussion. Nothing here reaches the agent unless the person
 * uses an answer; while the agent works, answers read a snapshot of the worktree.
 */
export function AskPanel({
  conversation, defaultModel, models, runtimes, connections, catalogs, onDiscoverModels, threadId, draft, onDraftChange,
  subject, onSubjectChange, subjectNames, answerAction, focusToken, onClose, returnFocusRef, docked, autoFocus
}: {
  conversation: AskConversation;
  /** The task's runtime and model, which answer until another is chosen. */
  defaultModel: SideQuestionModelChoice;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  /** This computer's connections: Ask offers the models of the task session's (`defaultModel.connectionId`) alone. */
  connections?: readonly ConnectionSummary[];
  catalogs?: readonly ConnectionCatalog[];
  onDiscoverModels?(runtimeId: string): Promise<void>;
  threadId: string;
  draft: string;
  onDraftChange(text: string): void;
  /** What the next question is about; cleared once it is asked. */
  subject?: AskSubject;
  onSubjectChange(subject: AskSubject | undefined): void;
  /** What the task's findings, intents and discussions are called, so a question names what it was about. */
  subjectNames: AskSubjectNames;
  /** What an answer can be used for where the panel is open: a follow-up, or the review request. */
  answerAction: { label: string; onUse(text: string): void };
  /** Changes when the person asks from elsewhere, such as a finding, so the field takes focus. */
  focusToken?: number;
  onClose(): void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  docked?: boolean;
  autoFocus?: boolean;
}) {
  const [choice, setChoice] = useState(defaultModel);
  // The run the person pressed Stop on, and why stopping it failed: the control says stopping at once.
  const [stopping, setStopping] = useState<{ runId: string; error?: string }>();
  // The session's connection, shown even where the person hid it from other pickers: Ask runs on nothing else.
  const sessionConnection = effectiveConnectionId(defaultModel.runtimeId, defaultModel.connectionId);
  const askConnections = useMemo(() => connections?.filter((connection) => connection.id === sessionConnection)
    .map((connection) => ({ ...connection, hidden: false })), [connections, sessionConnection]);
  const chosenModel = models.find((model) => model.runtimeId === choice.runtimeId && model.model === choice.model);
  // Ask waits on the session's connection's own readiness, not the runtime's own login's.
  const askRuntime = runtimes.find((runtime) => runtime.preflight.runtime.id === choice.runtimeId);
  const askConnection = connections?.find((connection) => connection.id === sessionConnection);
  const unavailable = conversation.held ?? (conversation.hostChooses ? undefined : runtimeExecutionUnavailableReason(
    askRuntime && connectionRuntimeState(askRuntime, askConnection, catalogs?.find((catalog) => catalog.connectionId === askConnection?.id)),
    'SIDE_QUESTION'
  ));
  const questions = useMemo(() => sideThreadQuestions(conversation.records.instructions, threadId), [conversation.records.instructions, threadId]);
  const runs = useMemo(
    () => conversation.records.runs.filter((run) => questions.some((question) => question.runId === run.id)),
    [conversation.records.runs, questions]
  );
  const turns = useSessionTurns({
    runs,
    items: conversation.records.items,
    instructions: questions,
    plans: conversation.records.plans,
    interactions: conversation.records.interactions
  });
  const active = runs.find((run) => isActiveRunStatus(run.status));
  // The panel's own copy of a question stands until a run carries it, so a refused one keeps its cause, Edit and Retry.
  const outbox = useOutbox((id) => runs.some((run) => questions.some((question) => question.id === id && question.runId === run.id)));
  const unattached = unattachedInstructions(questions, runs).filter((question) => !outbox.messages.some((message) => message.id === question.id));
  const stopError = stopping?.runId === active?.id ? stopping?.error : undefined;
  const placeholder = askPlaceholder(subject);

  return (
    <ConversationPanel
      title="Ask"
      label="Ask about the task"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      docked={docked}
      autoFocus={autoFocus}
      focusToken={focusToken}
      tools={conversation.hostChooses ? undefined : (
        <AgentModelSelector
          label="Ask model"
          presentation="compact"
          runtimeId={choice.runtimeId}
          modelId={chosenModel?.id ?? ''}
          fallbackSummary={choice.model}
          reasoningEffort={choice.reasoningEffort ?? ''}
          models={models}
          runtimes={runtimes}
          {...(askConnections ? { connections: askConnections, activeConnections: { [defaultModel.runtimeId]: sessionConnection }, ...(catalogs ? { catalogs } : {}) } : {})}
          {...(choice.connectionId ? { connectionId: choice.connectionId } : {})}
          disabled={Boolean(active)}
          showSelectionError={false}
          showRuntimeLabel={false}
          onDiscoverModels={onDiscoverModels}
          onSelectionChange={(runtimeId, modelId, kept) => {
            const next = models.find((candidate) => candidate.id === modelId && candidate.runtimeId === runtimeId);
            // Ask runs on the task session's connection whatever model is chosen.
            setChoice({ runtimeId, model: next?.model, modelProvider: next?.modelProvider, reasoningEffort: resolveReasoningEffort(next, kept),
              ...(defaultModel.connectionId ? { connectionId: defaultModel.connectionId } : {}) });
          }}
          onReasoningEffortChange={(reasoningEffort) => setChoice({ ...choice, reasoningEffort: reasoningEffort || undefined })}
        />
      )}
      composer={{
        placeholder,
        hint: unavailable ?? stopError ?? '',
        held: Boolean(active || unavailable),
        draft,
        onDraftChange,
        sending: outbox.sending,
        onSubmit: (text) => {
          const asked = { threadId, text, ...(conversation.hostChooses ? {} : { model: choice }), ...(subject ? { subject } : {}) };
          outbox.send(text, (messageId) => conversation.ask({ ...asked, messageId }));
          onSubjectChange(undefined);
        },
        ...(active && canStopTaskRun(active) ? { stop: {
          stopping: active.status === 'INTERRUPTING' || (stopping?.runId === active.id && !stopping.error),
          held: Boolean(conversation.held),
          onStop: () => {
            setStopping({ runId: active.id });
            conversation.stop(active.id).catch((caught: unknown) => setStopping({ runId: active.id, error: caught instanceof Error ? caught.message : String(caught) }));
          }
        } } : {}),
        above: subject ? (
          <div className="tm-ask__subject">
            <CornerUpLeft size={13} aria-hidden="true" />
            <span>{askSubjectLabel(subject, subjectNames)}</span>
            <Tooltip label="Ask about the whole task instead">
              <button type="button" className="tm-iconbtn" aria-label="Ask about the whole task instead" onClick={() => onSubjectChange(undefined)}>
                <X size={13} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        ) : undefined
      }}
    >
      {turns.map((turn, index) => {
        const question = questions.find((candidate) => candidate.id === turn.opener?.key);
        const answer = turn.state === 'completed' ? sideQuestionFollowUp(turn) : undefined;
        const snapshot = sideQuestionSnapshotNote(question);
        return (
          <div key={turn.key} className="tm-side-conversation__exchange">
            {question?.subject ? <p className="tm-ask__about">{askSubjectLabel(question.subject, subjectNames)}</p> : null}
            <Turn turn={turn} billedBefore={turns[index - 1]?.run.billing} onReadArtifact={conversation.readArtifact} />
            {snapshot ? <p className="tm-side-conversation__note">{snapshot}</p> : null}
            {answer ? (
              <button type="button" className="ghost-button" onClick={() => answerAction.onUse(answer)}>
                <CornerDownLeft size={13} aria-hidden="true" />
                {answerAction.label}
              </button>
            ) : null}
          </div>
        );
      })}
      <UnattachedMessages instructions={unattached} />
      <OutboxMessages messages={outbox.messages} onRetry={outbox.retry} onEdit={(message) => {
        outbox.discard(message.id);
        if (!draft.trim()) onDraftChange(message.text);
      }} />
      <WorkingLine active={Boolean(active && (active.status === 'QUEUED' || active.status === 'STARTING' || !turns.at(-1)?.entries.length))}
        label={active?.status === 'INTERRUPTING' ? 'Stopping…' : 'Reading the task…'} since={active?.startedAt ?? ''} />
    </ConversationPanel>
  );
}
