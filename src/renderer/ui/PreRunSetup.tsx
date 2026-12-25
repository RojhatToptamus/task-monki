import { useRef, useState } from 'react';
import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { connectionRuntimeState, namedConnection, type ActiveConnections } from '../model/connections';
import type {
  AgentExecutionSettings,
  AgentModel,
  AgentRuntimeState,
  InstructionAttachments,
  WorktreeSetup
} from '../../shared/contracts';
import type { AttachmentContent, TaskAttachmentRecord } from '../../shared/attachments';
import {
  resolveReasoningEffort,
  selectModel
} from '../model/agentExecutionSettings';
import { matchingExecutionPolicyPreset, presetNetworkAccess, settingsForExecutionPolicyPreset } from '../model/agentPermissions';
import { AgentModelSelector } from './AgentModelSelector';
import { AccessMenu } from './AccessMenu';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { StoredAttachmentChip } from './AttachmentChip';
import { StackedLabel } from './StackedLabel';
import { useTaskAttachments, type AttachmentComposerOptions } from './useTaskAttachments';
import { worktreeSetupHold } from '../../shared/repositorySetup';
import { ActionError, BusyButton, useAction } from './useAction';
import { failureMessage } from './ErrorDetail';

/** What edits a task's request before its first turn, with its files: this computer's. */
export interface PreRunSetupEdit {
  promptDraft?: string;
  onSavePrompt(prompt: string, draftOnly?: boolean, files?: InstructionAttachments): Promise<void>;
  attachments: TaskAttachmentRecord[];
  attachmentOptions: AttachmentComposerOptions;
  onReadAttachment(id: string): Promise<AttachmentContent>;
  /** A task opened from an issue starts from the issue: a request of the person's own is optional. */
  promptOptional?: boolean;
}

/**
 * What the first turn runs on: the model and effort from the runtime's models, which for a runner
 * task are the ones its connected sources offer, and on this computer its access too.
 */
export interface PreRunAgentChoice {
  /** The task's runtime, which the first turn takes unless `settings` names another of `runtimes`. */
  runtimeId: string;
  settings: AgentExecutionSettings;
  models: AgentModel[];
  /** The runtimes the first turn may take: the task's, and on a runner each other its driver may choose there. */
  runtimes: AgentRuntimeState[];
  /** The connections its models are grouped by: This computer's, or the person's own on the runner beside the team's account. */
  connections?: readonly ConnectionSummary[];
  catalogs?: readonly ConnectionCatalog[];
  /** Each provider's active source, which a turn that names no connection runs on. */
  activeConnections?: ActiveConnections;
  onSettingsChange(settings: AgentExecutionSettings): void;
  onDiscoverModels?(runtimeId: string): Promise<void>;
  /** The person sets the turn's access; a runner's operator sets its own. */
  access: boolean;
}

/**
 * A new worktree's setup, which runs before the first turn: how it went, and for its driver,
 * after a failure, running it again or starting without it.
 */
export interface PreRunWorktreeSetup {
  setup: WorktreeSetup;
  onRun?(intent: 'RUN' | 'SKIP'): Promise<void>;
}

/** The step that starts the task, with the request as it now reads. */
interface PreRunAction {
  label: string;
  disabled?: boolean;
  /** Why the step waits, said where everyone can read it. */
  title?: string;
  /**
   * A start that returns its sending holds the step until the task's first turn replaces this
   * section, unless it fails or `error` says the start came back unapplied.
   */
  onClick(request: string): void | Promise<void>;
  error?: string;
}

/**
 * Before a task's first turn: its request and the step that starts it. Where the task is set up
 * here (this computer), `setup` edits the request and its files; a runner task's request is read
 * as its creator wrote it. `agent` chooses what the turn runs on, where there is a choice.
 */
export function PreRunSetup({ prompt, disabled, action, setup, agent, worktreeSetup }: {
  prompt: string;
  disabled?: boolean;
  action?: PreRunAction;
  setup?: PreRunSetupEdit;
  agent?: PreRunAgentChoice;
  worktreeSetup?: PreRunWorktreeSetup;
}) {
  const promptOptional = setup?.promptOptional;
  const [text, setText] = useState(setup?.promptDraft ?? prompt);
  const [saved, setSaved] = useState(prompt);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string>();
  // A start that waited for setup and did not go is made again: setup failed, or `error` says why.
  if (starting && (worktreeSetup?.setup.status === 'FAILED' || action?.error)) setStarting(false);
  // The new worktree's setup holds the step while it runs or after it failed.
  const setupHold = worktreeSetupHold(worktreeSetup?.setup);
  const held = Boolean(action?.disabled || setupHold);
  const heldTitle = action?.title ?? setupHold;
  const writes = useRef<Promise<void>>(Promise.resolve());
  const pendingText = useRef<string | undefined>(undefined);
  // The runtime the first turn takes: the one its settings chose among those offered, else the task's.
  const offered = (id: string | undefined) => agent?.runtimes.find((runtime) => runtime.preflight.runtime.id === id);
  const chosenRuntime = offered(agent?.settings.runtimeId) ?? offered(agent?.runtimeId);
  const runtimeId = chosenRuntime?.preflight.runtime.id ?? agent?.runtimeId ?? '';
  const selectedModel = agent ? selectModel(agent.models, agent.settings.model, runtimeId, agent.settings.modelProvider) : undefined;
  const files = useTaskAttachments(setup
    ? { ...setup.attachmentOptions, model: selectedModel, blocked: saving, preserveDraftOnClose: true }
    : { enabled: false, blocked: true });
  const dirty = Boolean(setup) && (text.trim() !== saved || (!text.trim() && !promptOptional) || files.items.length > 0);
  const changePrompt = (value: string) => {
    if (!setup) return;
    const { onSavePrompt } = setup;
    setText(value);
    pendingText.current = value;
    writes.current = writes.current.catch(() => undefined).then(async () => {
      if (pendingText.current === undefined) return;
      const draft = pendingText.current;
      pendingText.current = undefined;
      await onSavePrompt(draft, true);
      setSaveError(undefined);
    });
    void writes.current.catch(() => setSaveError('The draft could not be saved. Keep this page open and try again.'));
  };
  const savePrompt = async (): Promise<boolean> => {
    if (!setup) return true;
    const { onSavePrompt } = setup;
    if (saving || files.busy || files.hasErrors || files.modelError || (!text.trim() && !promptOptional)) return false;
    setSaving(true);
    try {
      await writes.current.catch(() => undefined);
      const attachmentDraftId = await files.flushDraft();
      await onSavePrompt(text, false, attachmentDraftId ? { attachmentDraftId } : undefined);
      await files.finishAdoption();
      setSaved(text.trim());
      setText(text.trim());
      setSaveError(undefined);
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      return false;
    } finally { setSaving(false); }
  };
  // Starting saves the prompt first, so there is no separate save step. `setupSkipped`: the driver
  // just started without the failed setup, which still holds the step until the page reads again.
  const submit = async (setupSkipped = false) => {
    if (dirty && !(await savePrompt())) return;
    if (!action || action.disabled || (setupHold && !setupSkipped) || pending) return;
    const sending = action.onClick(text.trim());
    if (!sending) return;
    setStarting(true);
    setStartError(undefined);
    try {
      await sending;
    } catch (caught) {
      setStartError(failureMessage(caught, 'The agent did not start.'));
      setStarting(false);
    }
  };
  // Sent, a start waits for its first turn, which replaces this section; one that came back unapplied may be made again.
  const pending = starting && !action?.error && !startError;
  // The first turn's connection gates its start with its own readiness, not the runtime's own login's.
  const connection = agent ? namedConnection(agent.connections, runtimeId, agent.settings.connectionId, agent.activeConnections) : undefined;
  const turnRuntime = chosenRuntime
    ? connectionRuntimeState(chosenRuntime, connection, agent?.catalogs?.find((catalog) => catalog.connectionId === connection?.id))
    : undefined;
  const readiness = turnRuntime?.preflight.readiness;
  const runtimeReason = readiness && !readiness.canStart ? readiness.detail ?? readiness.summary : undefined;
  const presets = agent?.access ? chosenRuntime?.preflight.capabilities.executionPolicy.presets ?? [] : [];
  const preset = agent ? matchingExecutionPolicyPreset(presets, agent.settings) : undefined;
  const fileError = files.draftError ?? files.modelError ?? files.overflowError;
  const canSubmit = !saving && !pending && !files.busy && !files.hasErrors && !files.modelError
    && (text.trim().length > 0 || Boolean(promptOptional) || !setup) && (action ? !held && !runtimeReason : dirty);
  const failed = saveError ?? (pending ? undefined : startError ?? action?.error);

  return <section className="tm-prerun" aria-label="Start this task">
    {worktreeSetup?.setup.status === 'FAILED' ? <FailedSetup {...worktreeSetup} onStarted={() => submit(true)} /> : null}
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <AttachmentComposerShell
        className="tm-prerun__composer"
        {...(setup ? { attachments: files } : {})}
        attachmentLabel="Prompt attachments"
        // A disabled action says why where everyone can read it, not only in a hover title.
        hint={failed ? <span role="alert">{failed}</span> : fileError ?? runtimeReason ?? (held ? heldTitle : undefined)}
        toolbarStart={agent ? <>
          <AgentModelSelector
            label="Model"
            presentation="compact"
            runtimeId={runtimeId}
            modelId={selectedModel?.id ?? agent.settings.model ?? ''}
            reasoningEffort={agent.settings.reasoningEffort}
            models={agent.models}
            runtimes={agent.runtimes}
            {...(agent.connections ? { connections: agent.connections, activeConnections: agent.activeConnections ?? {} } : {})}
            {...(agent.catalogs ? { catalogs: agent.catalogs } : {})}
            {...(agent.settings.connectionId ? { connectionId: agent.settings.connectionId } : {})}
            disabled={disabled}
            fallbackSummary={agent.settings.model}
            onDiscoverModels={agent.onDiscoverModels}
            onSelectionChange={(nextRuntimeId, nextModelId, kept) => {
              const model = selectModel(agent.models, nextModelId, nextRuntimeId);
              // A model chosen here runs on its provider's active source: the turn names no connection.
              const { connectionId: _previous, ...settings } = agent.settings;
              agent.onSettingsChange({
                ...settings,
                runtimeId: nextRuntimeId,
                model: model?.model ?? nextModelId,
                modelProvider: model?.modelProvider,
                reasoningEffort: resolveReasoningEffort(model, kept)
              });
            }}
            onReasoningEffortChange={(value) => agent.onSettingsChange({ ...agent.settings, reasoningEffort: value })}
          />
          {presets.length ? <AccessMenu
            presets={presets}
            selected={preset}
            networkOn={presetNetworkAccess(preset, agent.settings.networkAccess)}
            disabled={disabled}
            onPresetChange={(next) => agent.onSettingsChange({ ...agent.settings, ...settingsForExecutionPolicyPreset(next, { networkAccess: agent.settings.networkAccess }) })}
            onNetworkChange={(networkAccess) => agent.onSettingsChange({ ...agent.settings, networkAccess })}
          /> : null}
        </> : null}
        toolbarAction={action
          ? <button type="submit" className="primary-button button--sm" disabled={!canSubmit} title={heldTitle}>
            <StackedLabel shown={pending && !held ? 'Starting…' : action.label} labels={[action.label, 'Starting…']} centred />
          </button>
          : setup ? <button type="submit" className="outline-button button--sm" disabled={!canSubmit}>{saving ? 'Saving…' : 'Save'}</button> : null}
      >
        {!setup ? <p className="tm-prerun__prompt">{prompt}</p> : <>
        <label className="tm-visually-hidden" htmlFor="initial-task-prompt">Task prompt</label>
        <textarea className="tm-composer__input" id="initial-task-prompt" rows={8} value={text} readOnly={saving} maxLength={65_536}
          placeholder="Describe the task"
          onPaste={files.paste}
          onChange={(event) => changePrompt(event.target.value)}
          onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault(); void submit();
            }
          }} />
        {setup.attachments.length ? <ul className="task-attachments" aria-label="Saved prompt attachments">
          {setup.attachments.map((attachment) => <StoredAttachmentChip key={attachment.id} attachment={attachment} onRead={() => setup.onReadAttachment(attachment.id)} />)}
        </ul> : null}
        </>}
      </AttachmentComposerShell>
    </form>
  </section>;
}

/**
 * A setup that failed, which holds the first turn: its exit code, what it printed, and for
 * the driver, running it again with the repository's setup as saved now, or starting without it in
 * one press: setup is skipped, then the step starts as its own button does (`onStarted`).
 */
function FailedSetup({ setup, onRun, onStarted }: PreRunWorktreeSetup & { onStarted(): Promise<void> }) {
  const action = useAction<'RUN' | 'SKIP'>();
  const run = (intent: 'RUN' | 'SKIP') => {
    if (onRun) void action.run(async () => { await onRun(intent); if (intent === 'SKIP') await onStarted(); }, intent);
  };
  return <div className="tm-prerun__setup" role="group" aria-label="Setup">
    <p className="tm-error">{setup.exitCode !== undefined ? `Setup failed with exit code ${setup.exitCode}.` : 'Setup failed.'}</p>
    {setup.log ? <pre className="tm-prerun__setup-log" tabIndex={0} aria-label="Setup output">{setup.log}</pre> : null}
    <ActionError error={action.error} />
    {onRun ? <div className="tm-prerun__setup-actions">
      <BusyButton className="ghost-button button--sm" state={action.state('SKIP')} label="Start without setup" disabled={Boolean(action.running)} onClick={() => run('SKIP')} />
      <BusyButton className="outline-button button--sm" state={action.state('RUN')} label="Run setup again" busyLabel="Running…" disabled={Boolean(action.running)} onClick={() => run('RUN')} />
    </div> : null}
  </div>;
}
