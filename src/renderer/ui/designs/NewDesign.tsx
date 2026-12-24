import { ChevronDown, FolderGit2, Laptop, Server } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CustomAgentProfile } from '../../../shared/agentProfiles';
import type { ClipboardAttachmentImage, AttachmentDraftSnapshot, DiscardTaskAttachmentDraftRequest, StageTaskAttachmentBatchRequest } from '../../../shared/attachments';
import { isWorkRepository, type AgentExecutionSettings, type AgentModel, type AgentRuntimeState, type CreateDesignRequest, type DesignRepositoryInspection, type Repository } from '../../../shared/contracts';
import { gitHubFullName } from '../../../shared/gitHostRepository';
import type { HubClient, TeamRunner } from '../../api/hubClient';
import { resolveReasoningEffort, selectModel } from '../../model/agentExecutionSettings';
import { designModelUnavailableReason, designRuntimeUnavailableReason, supportedDesignModels } from '../../model/designs';
import { buildRepositoryOptions } from '../../model/repositories';
import { defaultRunner } from '../../model/runnerTask';
import { runnerAwayWords, runnerPresenceWord } from '../../model/team';
import { emptyRepositoriesNote, teamRepositoryRows } from '../../model/teamRepositories';
import { creationRequiresUnchangedRetry } from '../../model/taskAttachmentComposer';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { AgentModelSelector } from '../AgentModelSelector';
import { AgentProfileSelect } from '../AgentProfileSelect';
import { AttachmentComposerShell } from '../AttachmentComposerShell';
import { useTeamRepositories } from '../team/useTeamRepositories';
import { SendControl } from '../SendControl';
import { useTaskAttachments } from '../useTaskAttachments';
import { DESIGN_BROWSER, downloadWords, type ProgramDownload } from '../../../shared/programs';
import type { DownloadsStore } from '../../api/downloads';
import { FactLine } from '../FactLine';
import { ActionButton, useAction } from '../useAction';
import { useDownloads } from '../useDownloads';

/** A new Design on a runner, as its hub takes one: in one of its team's repositories, from a brief. */
export interface RunnerDesignCreation {
  hostId: string;
  repositoryId: string;
  /** Its `owner/name` as the team's list shows it, which the hub checks. */
  repositoryName: string;
  brief: string;
  /** The id the hub reserves for it: the same one each time this composer sends it again. */
  designId: string;
}

/** Where a runner's Design may be made: the hub's client, the teams the person may create in, by id, and their runners. */
export interface RunnerDesignPlaces {
  client: HubClient;
  teams: ReadonlyMap<string, string>;
  runners: readonly TeamRunner[];
  onCreate(input: RunnerDesignCreation): Promise<void>;
}

/** This computer's New Design: its repositories, agents and files. */
export interface LocalDesignPlace {
  repositories: readonly Repository[];
  onInspectRepository?(repositoryId: string): Promise<DesignRepositoryInspection>;
  agentProfiles: readonly CustomAgentProfile[];
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  defaultAgentSettings?: AgentExecutionSettings;
  onDiscoverAgentRuntimeModels?(runtimeId: string): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(input: DiscardTaskAttachmentDraftRequest): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onCreate(input: CreateDesignInput): Promise<void>;
}

/** What This computer's New Design sends. */
export type CreateDesignInput = Pick<CreateDesignRequest,
  'source' | 'brief' | 'agentProfileId' | 'creationToken' | 'runtimeId' | 'model' | 'modelProvider' | 'reasoningEffort' | 'attachmentDraftId'>;

const LOCAL = 'local';

/**
 * New Design: one composer, wherever the Design is made. Where it lives (This computer or a
 * runner, shown only where there is a choice) and what it starts from (Blank or a repository) are
 * chips in its toolbar, as the model is; a runner chooses its own agent and model and takes no files.
 */
export function NewDesign({ head, local, runners }: {
  /** The workspace's head: the history toggle, the title and Close, held while it sends. */
  head(busy: boolean): ReactNode;
  local?: LocalDesignPlace;
  runners?: RunnerDesignPlaces;
}) {
  const places = useMemo(() => (runners?.runners ?? []).filter((runner) => runners?.teams.has(runner.organizationId)), [runners]);
  const [place, setPlace] = useState<string>(() => (local ? LOCAL : defaultRunner(places) ?? LOCAL));
  const runner = place === LOCAL ? undefined : places.find((candidate) => candidate.hostId === place);
  const [brief, setBrief] = useState('');
  const [repositoryId, setRepositoryId] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  // A runner's repositories: its team's, from the hub.
  const teamLists = useTeamRepositories(runners?.client, runners ? [...runners.teams.keys()] : []);
  const teamRows = teamRepositoryRows(teamLists.lists ?? []).filter((row) => row.organizationId === runner?.organizationId);
  const teamRow = teamRows.find((row) => row.repository.id === repositoryId) ?? teamRows[0];
  const [designId] = useState(() => crypto.randomUUID());

  // This computer's repositories, read for their current branch once chosen.
  const localOptions = useMemo(() => buildRepositoryOptions({
    repositories: (local?.repositories ?? []).filter((item) => isWorkRepository(item) && item.status === 'AVAILABLE'),
    tasks: []
  }), [local?.repositories]);
  const [inspection, setInspection] = useState<DesignRepositoryInspection>();
  const [inspecting, setInspecting] = useState(false);
  const inspectionRequest = useRef(0);
  const base = inspection?.bases[0];
  const inspectRepository = async (id: string) => {
    const request = ++inspectionRequest.current;
    setRepositoryId(id);
    setInspection(undefined);
    setError(undefined);
    if (!id) return;
    setInspecting(true);
    try {
      const next = await local?.onInspectRepository?.(id);
      if (request === inspectionRequest.current) setInspection(next);
    } catch (caught) {
      if (request === inspectionRequest.current) setError(caught instanceof Error ? caught.message : 'Could not read the repository.');
    } finally {
      if (request === inspectionRequest.current) setInspecting(false);
    }
  };

  // This computer's agent: the default where Design Mode supports it.
  const runtimes = local?.runtimes ?? [];
  const models = local?.models ?? [];
  const defaults = local?.defaultAgentSettings;
  const selectableModels = supportedDesignModels(runtimes, models);
  const runtimeIds = new Set(runtimes.map((runtime) => runtime.preflight.runtime.id));
  const [agentProfileId, setAgentProfileId] = useState<string>();
  const [creationToken] = useState(() => crypto.randomUUID());
  const [chosen, setChosen] = useState<{ runtimeId: string; modelId: string; reasoningEffort?: string }>();
  const preferredRuntimeId = selectableModels.some((model) => model.runtimeId === defaults?.runtimeId) ? defaults?.runtimeId : undefined;
  const runtimeId = chosen && runtimeIds.has(chosen.runtimeId) ? chosen.runtimeId
    : preferredRuntimeId ?? selectableModels[0]?.runtimeId ?? runtimes[0]?.preflight.runtime.id ?? '';
  const model = selectableModels.find((candidate) => candidate.id === chosen?.modelId && candidate.runtimeId === runtimeId)
    ?? selectModel(selectableModels, defaults?.model, runtimeId, defaults?.modelProvider);
  // A Design's effort when none is chosen.
  const designReasoningDefault = (candidate: AgentModel) =>
    resolveReasoningEffort(candidate, defaults?.reasoningEffort);
  const reasoningEffort = (chosen?.reasoningEffort !== undefined ? resolveReasoningEffort(model, chosen.reasoningEffort)
    : model && designReasoningDefault(model)) ?? '';
  const runtime = runtimes.find((candidate) => candidate.preflight.runtime.id === runtimeId);
  const runtimeReason = runtime ? designRuntimeUnavailableReason(runtime, models) : undefined;
  const [creationOutcomeUnknown, setCreationOutcomeUnknown] = useState(false);
  const locked = submitting || creationOutcomeUnknown;
  const attachments = useTaskAttachments({
    enabled: Boolean(runtime && runtime.preflight.capabilities.attachmentDelivery.maturity !== 'unsupported'),
    blocked: locked,
    model,
    onStageBatch: (input) => local ? local.onStageAttachmentBatch(input) : Promise.reject(new Error('Files go to This computer\'s Designs.')),
    onDiscard: (draftId) => local ? local.onDiscardAttachmentDraft({ draftId }) : Promise.resolve(),
    ...(local?.onReadClipboardImage ? { onReadClipboardImage: local.onReadClipboardImage } : {})
  });
  const takesFiles = !runner && Boolean(runtime && runtime.preflight.capabilities.attachmentDelivery.maturity !== 'unsupported');

  // Design's own browser, which This computer downloads once.
  const downloads = useDownloads();
  const browser = runner ? undefined : downloads?.states[DESIGN_BROWSER];

  // Why it cannot be created yet, in a few words: the one reason beside Send.
  const none = teamLists.lists && teamRows.length === 0
    ? emptyRepositoriesNote((teamLists.lists ?? []).filter((list) => list.organizationId === runner?.organizationId), () => false).words
    : teamLists.error;
  const reason = runner
    ? runnerAwayWords({ ...runner, lastSeenAt: runner.lastSeenAt ?? null }) ?? (teamLists.lists ? none : undefined)
    : runtimeReason ?? (!runtimeId || !model ? 'No agent supports Designs' : undefined)
      ?? (browser ? 'Design needs its browser first' : undefined)
      ?? (inspecting ? 'Reading the repository…' : undefined)
      ?? (attachments.isReadingClipboardImage ? 'Reading clipboard image…' : undefined);
  const ready = Boolean(brief.trim()) && !submitting && !reason && (runner
    ? Boolean(teamRow)
    : Boolean(model) && (!repositoryId || Boolean(base)) && !attachments.busy && !attachments.hasErrors && !attachments.modelError);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      if (runner && teamRow && runners) {
        await runners.onCreate({ hostId: runner.hostId, repositoryId: teamRow.repository.id, repositoryName: gitHubFullName(teamRow.repository),
          brief: brief.trim(), designId });
      } else if (local && model) {
        await createLocal(local, model);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the Design.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  const createLocal = async (target: LocalDesignPlace, chosenModel: AgentModel) => {
    let unchangedRetry = false;
    try {
      const attachmentDraftId = await attachments.prepareForCreate();
      try {
        await target.onCreate({
          brief: brief.trim(),
          ...(repositoryId && base ? { source: { kind: 'EXISTING_REPOSITORY' as const, repositoryId, baseRef: base.refName, expectedBaseSha: base.sha } } : {}),
          ...(agentProfileId ? { agentProfileId } : {}),
          creationToken,
          runtimeId,
          model: chosenModel.model,
          ...(chosenModel.modelProvider ? { modelProvider: chosenModel.modelProvider } : {}),
          reasoningEffort: reasoningEffort || undefined,
          ...(attachmentDraftId ? { attachmentDraftId } : {})
        });
      } catch (caught) {
        unchangedRetry = creationRequiresUnchangedRetry(caught);
        await attachments.markCreateFailed(unchangedRetry);
        if (unchangedRetry) setCreationOutcomeUnknown(true);
        throw caught;
      }
      await attachments.finishAdoption();
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : 'Could not create the Design.';
      throw new Error(unchangedRetry ? `The Design may have been created. Retrying sends the same one. ${detail}` : detail);
    }
  };

  const choosePlace = (next: string) => {
    if (next === place) return;
    setPlace(next);
    setError(undefined);
    void inspectRepository('');
  };
  const placeChip = (local ? 1 : 0) + places.length > 1 ? (
    <ActionMenu className="tm-composer-chip" selection="single" side="top" align="start" disabled={locked}
      label={`Place: ${runner?.name ?? 'This computer'}`}
      trigger={<>
        {runner ? <Server size={13} aria-hidden="true" /> : <Laptop size={13} aria-hidden="true" />}
        <span>{runner?.name ?? 'This computer'}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </>}
      items={[
        ...(local ? [{ id: LOCAL, label: 'This computer', pressed: !runner, onSelect: () => choosePlace(LOCAL) }] : []),
        ...places.map((candidate): ActionMenuItem => ({
          id: candidate.hostId, label: candidate.name, pressed: candidate.hostId === runner?.hostId,
          ...(candidate.state === 'ONLINE' ? {} : { meta: runnerPresenceWord(candidate) }),
          onSelect: () => choosePlace(candidate.hostId)
        }))
      ]} />
  ) : null;

  // What it starts from: Blank, then This computer's repositories; a runner's Design is in one of its team's.
  const repositoryItems: ActionMenuItem[] = runner
    ? teamRows.map((row) => ({ id: row.repository.id, label: row.repository.name, pressed: row === teamRow,
      ...(runners && runners.teams.size > 1 ? { meta: runners.teams.get(row.organizationId) ?? '' } : {}),
      onSelect: () => setRepositoryId(row.repository.id) }))
    : [{ id: '', label: 'Blank', pressed: !repositoryId, onSelect: () => void inspectRepository('') },
      ...localOptions.map((option) => ({ id: option.id, label: localOptions.some((other) => other !== option && other.name === option.name) ? option.displayPath : option.name,
        pressed: option.id === repositoryId, onSelect: () => void inspectRepository(option.id) }))];
  const repositoryName = runner ? teamRow?.repository.name : localOptions.find((option) => option.id === repositoryId)?.name ?? 'Blank';
  const repositoryChip = repositoryItems.length > 1 || (runner && teamRow) ? (
    <ActionMenu className="tm-composer-chip" selection="single" side="top" align="start" disabled={locked}
      label={`Repository: ${repositoryName ?? ''}`}
      trigger={<>
        <FolderGit2 size={13} aria-hidden="true" />
        <span>{repositoryName}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </>}
      items={repositoryItems} />
  ) : null;

  const action = creationOutcomeUnknown ? 'Retry creation' : 'Create Design';
  return (
    <div className="tm-design-create">
      {head(submitting)}
      <form className="tm-design-create__body" onSubmit={(event) => void submit(event)}>
        <AttachmentComposerShell
          {...(takesFiles ? { attachments } : {})}
          className="tm-design-create__composer"
          attachmentLabel="Design references"
          removeDisabled={locked}
          toolbarStart={<>
            {placeChip}
            {repositoryChip}
            {local && !runner ? <>
              <AgentModelSelector
                label="Model"
                runtimeId={runtimeId}
                modelId={model?.id ?? ''}
                reasoningEffort={reasoningEffort}
                models={models}
                runtimes={runtimes}
                disabled={locked}
                presentation="compact"
                // The composer's reason says why no agent can make a Design.
                runtimeStated
                runtimeUnavailableReason={(candidate) => designRuntimeUnavailableReason(candidate, models)}
                modelUnavailableReason={(candidate, owner) => designModelUnavailableReason(owner, candidate)}
                onDiscoverModels={local.onDiscoverAgentRuntimeModels}
                defaultReasoningEffort={designReasoningDefault}
                // None kept: the new model's default (`reasoningEffort` above).
                onSelectionChange={(nextRuntimeId, nextModelId, kept) => setChosen({ runtimeId: nextRuntimeId, modelId: nextModelId,
                  ...(kept ? { reasoningEffort: kept } : {}) })}
                onReasoningEffortChange={(next) => setChosen({ runtimeId, modelId: model?.id ?? '', reasoningEffort: next })}
              />
              <AgentProfileSelect profiles={local.agentProfiles} value={agentProfileId} disabled={locked} onChange={setAgentProfileId} />
            </> : null}
          </>}
          hint={reason}
          toolbarAction={
            <SendControl state={submitting ? 'sending' : 'send'} label={action} disabled={!ready && !submitting} />
          }
        >
          <label className="tm-visually-hidden" htmlFor="new-design-brief">Brief</label>
          <textarea
            id="new-design-brief"
            className="tm-composer__input"
            value={brief}
            rows={2}
            placeholder="Describe what to design"
            readOnly={locked}
            onChange={(event) => setBrief(event.target.value)}
            onPaste={takesFiles ? attachments.paste : undefined}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </AttachmentComposerShell>
        {attachments.overflowError || attachments.modelError ? (
          <p className="tm-design-create__error" role="alert">{attachments.overflowError ?? attachments.modelError}</p>
        ) : null}
        {error ? <p className="tm-design-create__error" role="alert">{error}</p> : null}
        {browser && downloads ? <BrowserDownload download={browser} store={downloads.store} /> : null}
      </form>
    </div>
  );
}

/** Design's browser, while This computer does not have it: its size and Download, how far it is and Cancel, or why it ended. */
function BrowserDownload({ download, store }: { download: ProgramDownload; store: DownloadsStore }) {
  const action = useAction<'START' | 'CANCEL'>();
  const running = download.percent !== undefined;
  const words = downloadWords('Design\'s browser', download);
  return (
    <div className="tm-settings__open-line tm-design-create__browser">
      <p className={action.error || download.error ? 'tm-settings__line tm-settings__line--blocked' : 'tm-settings__line'} role="status">
        <FactLine facts={action.error ? [action.error.message] : running || download.error ? [words] : ['Design draws and checks in its own browser', words]} />
        {running ? (
          <span className="tm-visually-hidden" role="progressbar" aria-label="Browser download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={download.percent} />
        ) : null}
      </p>
      {running
        ? <ActionButton action={action} step="CANCEL" className="outline-button" label="Cancel" busyLabel="Canceling…" onRun={() => store.cancel(DESIGN_BROWSER)} />
        : <ActionButton action={action} step="START" className="outline-button" label={download.error ? 'Try again' : 'Download'} busyLabel="Starting…" onRun={() => store.start(DESIGN_BROWSER)} />}
    </div>
  );
}
