import { useMemo, useState, type RefObject } from 'react';
import { Pencil } from 'lucide-react';
import type { PreviewRecipeGenerationDraft } from '../../../shared/contracts';
import { resolveReasoningEffort } from '../../model/agentExecutionSettings';
import { isActiveRunStatus } from '../../model/agentSession';
import { proposalSummary } from '../../model/previewAgentRequests';
import { previewAgentUnavailableReason, type PreviewAgentSelection } from '../../model/previewAgentSelection';
import { canStopTaskRun } from '../../model/runProgress';
import { AgentModelSelector } from '../AgentModelSelector';
import { ConversationPanel } from '../ConversationPanel';
import { InteractionPanel } from '../InteractionPanel';
import { MessageQueue } from '../MessageQueue';
import { OutboxMessages, useOutbox } from '../outbox';
import { Turn, UnattachedMessages, unattachedInstructions, useSessionTurns, WorkingLine } from '../SessionTurns';
import type { PreviewAgentConversation } from './PreviewAgentProps';

/**
 * The Preview conversation: the same turns, steps, questions and queue as the task agent, on a
 * detached read-only session the person can point at any runtime and model. Every change the
 * agent wants comes back as a proposal. Chat and Configuration use the same save and review
 * flow; approval stays in the Preview controls.
 */
export function PreviewAgentPanel({ agent, selection, onSelectionChange, proposal, worktreePath, draft, onDraftChange, onReviewProposal, onSaveAndReview, savingProposal, onClose, returnFocusRef, docked, autoFocus }: {
  agent: PreviewAgentConversation;
  selection: PreviewAgentSelection;
  onSelectionChange(selection: PreviewAgentSelection): void;
  proposal?: PreviewRecipeGenerationDraft;
  worktreePath?: string;
  draft: string;
  onDraftChange(text: string): void;
  onReviewProposal(): void;
  onSaveAndReview(): void;
  savingProposal: boolean;
  onClose(): void;
  /** The control that toggles the panel. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Beside the Preview rather than over it; see ConversationPanel. */
  docked?: boolean;
  autoFocus?: boolean;
}) {
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const turns = useSessionTurns({
    runs: agent.runs, items: agent.items, instructions: agent.instructions, plans: agent.plans, interactions: agent.interactions, cwd: worktreePath
  });
  const active = agent.runs.find((run) => isActiveRunStatus(run.status));
  const questionPending = agent.interactions.some((item) => ['PENDING', 'RESPONDING'].includes(item.status));
  const pending = useMemo(
    () => agent.instructions
      .filter((item) => ['QUEUED', 'HELD'].includes(item.status) || (item.status === 'FAILED' && item.runId && !agent.runs.some((run) => run.id === item.runId)))
      .sort((a, b) => a.order - b.order),
    [agent.instructions, agent.runs]
  );
  const unattached = unattachedInstructions(agent.instructions, agent.runs);
  const outbox = useOutbox((id) => agent.instructions.some((item) => item.id === id));
  // The run the person pressed Stop on, or a step that failed, said in the composer's hint.
  const [stopping, setStopping] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const lastTurn = turns.at(-1);
  const lastLiveEntry = lastTurn?.state === 'active' ? lastTurn.entries.at(-1) : undefined;
  const liveWorkVisible = lastLiveEntry?.kind === 'steps' && lastLiveEntry.steps.some((step) => (step.kind === 'reasoning' ? step.active : step.row.status === 'active'));
  const workingLabel = active?.status === 'INTERRUPTING' ? 'Stopping…'
    : active?.status === 'STARTING' || active?.status === 'QUEUED' ? 'Starting…' : 'Working…';
  const model = agent.models.find((candidate) => candidate.model === selection.model && candidate.runtimeId === selection.runtimeId && (!selection.modelProvider || candidate.modelProvider === selection.modelProvider));
  const disabledReason = agent.disabledReason ?? (agent.hostChooses ? undefined : previewAgentUnavailableReason(selection, agent.runtimes));
  // A provider may accept aliases absent from its catalog (for example, "sonnet").
  // Execution resolution validates the requested model; catalog display cannot reject it.
  const selectionUnavailable = !agent.runtimes.some((runtime) => runtime.preflight.runtime.id === selection.runtimeId);
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await action();
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };
  const send = (text: string) => {
    if (!editing) {
      outbox.send(text, (id) => agent.send(text, id, selection));
      return;
    }
    void act(async () => {
      await agent.editQueued(editing.id, text);
      setEditing(undefined);
    });
  };
  return (
    <ConversationPanel
      title="Preview agent"
      label="Preview agent conversation"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      docked={docked}
      autoFocus={autoFocus}
      tools={agent.hostChooses ? undefined :
        <AgentModelSelector
          label="Preview agent model"
          presentation="compact"
          runtimeId={selection.runtimeId}
          modelId={model?.id ?? ''}
          fallbackSummary={selection.model}
          reasoningEffort={selection.reasoningEffort ?? ''}
          models={agent.models}
          runtimes={agent.runtimes}
          disabled={!!active}
          selectionUnavailable={selectionUnavailable}
          showSelectionError={false}
          showRuntimeLabel={false}
          onDiscoverModels={agent.onDiscoverModels}
          onSelectionChange={(runtimeId, modelId, kept) => {
            const next = agent.models.find((candidate) => candidate.id === modelId && candidate.runtimeId === runtimeId);
            onSelectionChange({ runtimeId, model: next?.model, modelProvider: next?.modelProvider, reasoningEffort: resolveReasoningEffort(next, kept) });
          }}
          onReasoningEffortChange={(reasoningEffort) => onSelectionChange({ ...selection, reasoningEffort: reasoningEffort || undefined })}
        />
      }
      composer={{
        placeholder: editing ? 'Edit the queued message' : active ? 'Queue a message for after this response' : turns.length ? 'Ask for a change or an explanation' : 'Ask about the preview',
        hint: disabledReason ?? failure ?? '',
        sendLabel: editing ? 'Save' : active ? 'Queue' : 'Send',
        held: !!disabledReason || (!editing && questionPending),
        draft: editing?.text ?? draft,
        onDraftChange: (text) => (editing ? setEditing({ ...editing, text }) : onDraftChange(text)),
        onSubmit: send,
        sending: outbox.sending || busy,
        ...(active && canStopTaskRun(active) && !editing ? { stop: {
          stopping: active.status === 'INTERRUPTING' || stopping === active.id,
          onStop: () => {
            setStopping(active.id);
            void act(agent.stop).then(() => setStopping(undefined));
          }
        } } : {}),
        above: (
          <>
            <MessageQueue
              items={pending.map((item) => ({ id: item.id, text: item.text, held: item.status !== 'QUEUED',
                ...(item.status === 'FAILED' ? { error: item.detail ?? 'The message was not sent.' } : { detail: item.detail }) }))}
              editingId={editing?.id}
              disabled={busy || !!editing}
              continueDisabledReason={disabledReason ?? (active ? 'Wait for the current response.' : undefined)}
              onContinue={(id) => void act(async () => {
                const item = pending.find((candidate) => candidate.id === id);
                if (item) await agent.send(item.text, item.id, selection);
              })}
              onEdit={(id) => {
                const item = pending.find((candidate) => candidate.id === id);
                if (item) setEditing({ id, text: item.text });
              }}
              onRemove={(id) => void act(async () => {
                await agent.editQueued(id);
                if (editing?.id === id) setEditing(undefined);
              })}
            />
            {editing ? (
              <div className="tm-agent-session__editing">
                <Pencil size={13} aria-hidden="true" />Editing queued message
                <button type="button" className="ghost-button" onClick={() => setEditing(undefined)} disabled={busy}>Cancel</button>
              </div>
            ) : null}
          </>
        )
      }}
    >
      {turns.map((turn, index) => (
        <Turn key={turn.key} turn={turn} billedBefore={turns[index - 1]?.run.billing} onReadArtifact={agent.readArtifact} />
      ))}
      <UnattachedMessages instructions={unattached} />
      <OutboxMessages messages={outbox.messages} onRetry={outbox.retry} onEdit={(message) => {
        outbox.discard(message.id);
        if (!draft.trim()) onDraftChange(message.text);
      }} />
      <WorkingLine active={Boolean(active && !questionPending && (active.status === 'INTERRUPTING' || active.status === 'STARTING' || active.status === 'QUEUED' || !liveWorkVisible))}
        label={workingLabel} since={active?.startedAt ?? ''} />
      <InteractionPanel interactions={agent.interactions} sessions={agent.sessions} onRespond={agent.respond} />
      {proposal ? (
        <div className="tm-preview-agent__proposal" role="status">
          <strong>{proposal.replacesExistingFile ? `Proposed changes to ${proposal.fileName}` : `Proposed ${proposal.fileName}`}</strong>
          {proposalSummary(proposal.yaml) ? <span>{proposalSummary(proposal.yaml)}</span> : null}
          <div className="tm-preview-agent__proposal-actions">
            <button type="button" className="ghost-button" onClick={onReviewProposal}>View changes</button>
            <button type="button" className="primary-button" disabled={savingProposal || !!active} title={active ? 'Wait for the agent to finish before saving.' : undefined} onClick={onSaveAndReview}>Save and review</button>
          </div>
        </div>
      ) : null}
    </ConversationPanel>
  );
}
