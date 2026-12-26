import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { Menu, type MenuItem } from '../../parts/Menu';
import { AgentProfileSelect } from '../AgentProfileSelect';
import { ChatField, type FieldMessage } from '../chat/ChatField';
import type { ChatHost } from '../chat/chatHost';
import { useWritingDesk } from '../chat/writing';
import { useTeamRepositories } from '../team/useTeamRepositories';
import { DESIGN_BROWSER, downloadWords, type ProgramDownload } from '../../../shared/programs';
import type { DownloadsStore } from '../../api/downloads';
import { FactLine } from '../FactLine';
import { ActionButton } from '../../parts/Button';
import { useAction } from '../../parts/useAction';
import { useDownloads } from '../useDownloads';
import { failureMessage } from '../../model/failureMessage';
import { FieldError } from '../../parts/Field';
import { unseen } from '../../parts/piece';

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
  /** `shows`: whether the page still shows the new Design as it is ready. */
  onCreate(input: RunnerDesignCreation, shows: () => boolean): Promise<void>;
}

/** This computer's New Design: its repositories, agents and files. */
export interface LocalDesignPlace {
  repositories: readonly Repository[];
  onInspectRepository?(repositoryId: string): Promise<DesignRepositoryInspection>;
  agentProfiles: readonly CustomAgentProfile[];
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  /** The agents are still being read: nothing is known of what they can do. */
  agentsReading?: boolean;
  defaultAgentSettings?: AgentExecutionSettings;
  onDiscoverAgentRuntimeModels?(runtimeId: string): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(input: DiscardTaskAttachmentDraftRequest): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onCreate(input: CreateDesignInput, shows: () => boolean): Promise<void>;
}

/** What This computer's New Design sends. */
export type CreateDesignInput = Pick<CreateDesignRequest,
  'source' | 'brief' | 'agentProfileId' | 'creationToken' | 'runtimeId' | 'model' | 'modelProvider' | 'reasoningEffort' | 'attachmentDraftId'>;

const LOCAL = 'local';
/** The Design that has no id yet, and what is written for it. */
const NEW = 'new';
const DRAFT = 'task-monki.new-design.draft';

/**
 * New Design: the field of a new chat, wherever the Design is made. Where it lives (This computer or a
 * runner, shown only where there is a choice) and what it starts from (Blank or a repository) are
 * chips in its toolbar, as the model is; a runner chooses its own agent and model and takes no files.
 */
export function NewDesign({ head, local, runners, starts }: {
  /** The workspace's head: the history toggle, the title and Close, held while it sends. */
  head(busy: boolean): ReactNode;
  local?: LocalDesignPlace;
  runners?: RunnerDesignPlaces;
  /** The person asked for it, so the field has the focus; for an empty list it only stands there. */
  starts: boolean;
}) {
  const places = useMemo(() => (runners?.runners ?? []).filter((runner) => runners?.teams.has(runner.organizationId)), [runners]);
  const [place, setPlace] = useState<string>(() => (local ? LOCAL : defaultRunner(places) ?? LOCAL));
  const runner = place === LOCAL ? undefined : places.find((candidate) => candidate.hostId === place);
  const [repositoryId, setRepositoryId] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const written = useWritingDesk().place(DRAFT);
  /** The person still looks at the new Design: a late one takes nobody out of another. */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const shows = () => here.current;

  // A runner's repositories: its team's, from the hub.
  const teamLists = useTeamRepositories(runners?.client, runners ? [...runners.teams.keys()] : []);
  const teamRows = teamRepositoryRows(teamLists.lists ?? []).filter((row) => row.organizationId === runner?.organizationId);
  const teamRow = teamRows.find((row) => row.repository.id === repositoryId) ?? teamRows[0];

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
      if (request === inspectionRequest.current) setError(failureMessage(caught, 'Could not read the repository.'));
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
  const agentsReading = Boolean(local?.agentsReading) && !runner;
  const runtimeReason = runtime ? designRuntimeUnavailableReason(runtime, models) : undefined;
  const takesFiles = !runner && Boolean(runtime && runtime.preflight.capabilities.attachmentDelivery.maturity !== 'unsupported');
  const { onDiscoverAgentRuntimeModels: discover } = local ?? {};
  const latest = useRef(local);
  latest.current = local;
  const agents = useMemo(() => (local && !runner ? { models, runtimes, ...(discover ? { discover } : {}) } : undefined), [Boolean(local), Boolean(runner), models, runtimes, discover]);
  const host = useMemo<ChatHost>(() => ({
    taskId: NEW, place: () => written,
    ...(agents && !agentsReading ? { agents } : {}), agentsReading,
    update: async () => undefined,
    removeChat: async () => undefined,
    writing: {
      send: async () => undefined, edit: async () => undefined, hold: async () => undefined, resend: async () => undefined, resume: async () => undefined,
      stop: async () => undefined, startNow: async () => undefined, allow: async () => undefined, answer: async () => undefined,
      ...(takesFiles ? { files: {
        onStageBatch: (input) => latest.current!.onStageAttachmentBatch(input),
        onDiscard: (draftId) => latest.current!.onDiscardAttachmentDraft({ draftId }),
        readClipboardImage: async () => latest.current?.onReadClipboardImage?.(),
        readDraft: () => Promise.reject(new Error('A new Design has no kept files.'))
      } } : {})
    }
  }), [agents, agentsReading, written, takesFiles]);

  // Design's own browser, which This computer downloads once.
  const downloads = useDownloads();
  const browser = runner ? undefined : downloads?.states[DESIGN_BROWSER];

  // Why it cannot be created yet, in a few words: the one reason beside Send.
  const none = teamLists.lists && teamRows.length === 0
    ? emptyRepositoriesNote((teamLists.lists ?? []).filter((list) => list.organizationId === runner?.organizationId), () => false).words
    : teamLists.error;
  const reason = submitting ? 'The Design starts' : runner
    ? runnerAwayWords({ ...runner, lastSeenAt: runner.lastSeenAt ?? null }) ?? (teamLists.lists ? none : undefined)
    : (agentsReading ? undefined : runtimeReason ?? (!runtimeId || !model ? 'No agent supports Designs' : undefined))
      ?? (browser ? 'Design needs its browser first' : undefined)
      ?? (inspecting ? 'Reading the repository…' : undefined)
      ?? (repositoryId && !base ? 'The repository has no branch to start from' : undefined);

  const send = async (message: FieldMessage) => {
    setSubmitting(true);
    setError(undefined);
    try {
      if (runner && teamRow && runners) {
        await runners.onCreate({ hostId: runner.hostId, repositoryId: teamRow.repository.id, repositoryName: gitHubFullName(teamRow.repository), brief: message.text.trim(), designId: message.id }, shows);
      } else if (local && model) {
        await createLocal(local, model, message);
      }
    } finally {
      setSubmitting(false);
    }
  };
  const createLocal = async (target: LocalDesignPlace, chosenModel: AgentModel, message: FieldMessage) => {
    const input: Omit<CreateDesignInput, 'creationToken'> = {
      brief: message.text.trim(),
      ...(repositoryId && base ? { source: { kind: 'EXISTING_REPOSITORY' as const, repositoryId, baseRef: base.refName, expectedBaseSha: base.sha } } : {}),
      ...(agentProfileId ? { agentProfileId } : {}),
      runtimeId,
      model: chosenModel.model,
      ...(chosenModel.modelProvider ? { modelProvider: chosenModel.modelProvider } : {}),
      reasoningEffort: reasoningEffort || undefined,
      ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {})
    };
    try {
      // The same words with the same choices again are the same creation, so a lost answer makes no second Design.
      await target.onCreate({ ...input, creationToken: message.id }, shows);
    } catch (caught) {
      const detail = failureMessage(caught, 'Could not create the Design.');
      throw new Error(creationRequiresUnchangedRetry(caught) ? `The Design may have been created. Sending it again as it is gets the same one. ${detail}` : detail);
    }
  };

  const choosePlace = (next: string) => {
    if (next === place) return;
    setPlace(next);
    setError(undefined);
    void inspectRepository('');
  };
  const placeChip = (local ? 1 : 0) + places.length > 1 ? (
    <Menu look="chip" selection="single" side="top" align="start" disabled={submitting}
      label={`Place: ${runner?.name ?? 'This computer'}`} trigger={runner?.name ?? 'This computer'}
      items={[
        ...(local ? [{ id: LOCAL, label: 'This computer', pressed: !runner, onSelect: () => choosePlace(LOCAL) }] : []),
        ...places.map((candidate): MenuItem => ({
          id: candidate.hostId, label: candidate.name, pressed: candidate.hostId === runner?.hostId,
          ...(candidate.state === 'ONLINE' ? {} : { meta: runnerPresenceWord(candidate) }),
          onSelect: () => choosePlace(candidate.hostId)
        }))
      ]} />
  ) : null;

  // What it starts from: Blank, then This computer's repositories; a runner's Design is in one of its team's.
  const repositoryItems: MenuItem[] = runner
    ? teamRows.map((row) => ({ id: row.repository.id, label: row.repository.name, pressed: row === teamRow,
      ...(runners && runners.teams.size > 1 ? { meta: runners.teams.get(row.organizationId) ?? '' } : {}),
      onSelect: () => setRepositoryId(row.repository.id) }))
    : [{ id: '', label: 'Blank', pressed: !repositoryId, onSelect: () => void inspectRepository('') },
      ...localOptions.map((option) => ({ id: option.id, label: localOptions.some((other) => other !== option && other.name === option.name) ? option.displayPath : option.name,
        pressed: option.id === repositoryId, onSelect: () => void inspectRepository(option.id) }))];
  const repositoryName = runner ? teamRow?.repository.name : localOptions.find((option) => option.id === repositoryId)?.name ?? 'Blank';
  const repositoryChip = repositoryItems.length > 1 || (runner && teamRow) ? (
    <Menu look="chip" selection="single" side="top" align="start" disabled={submitting}
      label={`Repository: ${repositoryName ?? ''}`} trigger={repositoryName}
      items={repositoryItems} />
  ) : null;

  return (
    <div className="tm-chat" data-new="">
      {head(submitting)}
      <div className="tm-chat__dock">
        <div className="tm-chat__column">
          <ChatField host={host} chatId={NEW} place={written} about={JSON.stringify([place, repositoryId, teamRow?.repository.id, base?.sha, agentProfileId, runtimeId, model?.id, reasoningEffort])} label="New Design" placeholder="Describe what to design" {...(reason ? { away: reason } : {})} held={agentsReading}
            settings={{ runtimeId, ...(model ? { model: model.model, modelProvider: model.modelProvider } : {}), reasoningEffort } as AgentExecutionSettings & { runtimeId: string }}
            // The field's own reason says why no agent can make a Design.
            limits={{ agent: (candidate) => designRuntimeUnavailableReason(candidate, models), model: (candidate, owner) => designModelUnavailableReason(owner, candidate) }}
            onSettings={(next) => {
              const now = selectModel(models, next.model, next.runtimeId, next.modelProvider);
              // Another model begins with the effort that Designs take when none is chosen.
              const effort = now && now.id !== model?.id ? designReasoningDefault(now) : next.reasoningEffort;
              setChosen({ runtimeId: next.runtimeId ?? runtimeId, modelId: now?.id ?? '', ...(effort ? { reasoningEffort: effort } : {}) });
            }}
            working={false} choosesWhen={false} agent="The agent" withAccess={false} autoFocus={starts}
            before={<>
              {placeChip}
              {repositoryChip}
              {local && !runner ? <AgentProfileSelect profiles={local.agentProfiles} value={agentProfileId} disabled={submitting} onChange={setAgentProfileId} /> : null}
            </>}
            onSend={send} onStop={() => undefined} />
          <FieldError>{error}</FieldError>
          {browser && downloads ? <BrowserDownload download={browser} store={downloads.store} /> : null}
        </div>
      </div>
    </div>
  );
}

/** Design's browser, while This computer does not have it: its size and Download, how far it is and Cancel, or why it ended. */
function BrowserDownload({ download, store }: { download: ProgramDownload; store: DownloadsStore }) {
  const action = useAction<'START' | 'CANCEL'>();
  const running = download.percent !== undefined;
  const words = downloadWords('Design\'s browser', download);
  return (
    <div className="tm-settings__open-line">
      <p className={action.error || download.error ? 'tm-settings__line tm-settings__line--blocked' : 'tm-settings__line'} role="status">
        <FactLine facts={action.error ? [action.error.message] : running || download.error ? [words] : ['Design draws and checks in its own browser', words]} />
        {running ? (
          <span {...unseen} role="progressbar" aria-label="Browser download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={download.percent} />
        ) : null}
      </p>
      {running
        ? <ActionButton action={action} step="CANCEL" className="outline-button" label="Cancel" busyLabel="Canceling…" onRun={() => store.cancel(DESIGN_BROWSER)} />
        : <ActionButton action={action} step="START" className="outline-button" label={download.error ? 'Try again' : 'Download'} busyLabel="Starting…" onRun={() => store.start(DESIGN_BROWSER)} />}
    </div>
  );
}
