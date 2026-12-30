import { useEffect, useEffectEvent, useState } from 'react';
import type { AgentExecutionPolicyPreset, AgentExecutionSettings, AgentModel } from '../../shared/contracts';
import { keptReasoningEffort } from '../model/agentExecutionSettings';
import { asksPerson, offeredPresets, presetRefusal } from '../model/agentPermissions';
import { effortWords, findModel, modelGroups, modelLabel, modelNameOf, modelWords, MODELS_SHOWN, type AgentCatalog, type ModelChoice, type ModelLimits } from '../model/chat/chatAgents';
import type { Choice, ChoiceGroup } from '../parts/choiceList';
import { Picker, PickerControl } from '../parts/picker';
import { recentModels, rememberModel } from './recentModels';
import { useOpenConnections } from './useConnections';

/** The agents of a page, and how it reads the models of one that names them only when asked. */
export interface ModelAgents extends AgentCatalog {
  discover?(runtimeId: string): Promise<void>;
}

export type ModelReading = 'idle' | 'loading' | 'failed';

const RECENT = 3;
const CONNECT = 'connect';
const NONE = 'none';
/** Reading an agent's models is a step inside the menu. */
const reads = (id: string) => id.startsWith('read:');

/**
 * The one control for an agent, its model, its effort and what it may do. Each agent shows its first models in its own
 * order, what is chosen and what the person used last; the others stand behind one row. The control names an access that
 * goes further than asking the person, because that must never be out of sight.
 */
export function ModelMenu({ label = 'Model', look = 'chip', agents, value, onChange, onEffort, defaultEffort, access, limits, none, onNone, marks, disabled = false, open, onOpenChange, side = 'top', note, onReading }: {
  label?: string;
  /** A chip in a row of tools, a field beside its name, or a word of a sentence. */
  look?: 'chip' | 'field' | 'word';
  agents: ModelAgents;
  value: Pick<AgentExecutionSettings, 'model' | 'modelProvider' | 'reasoningEffort'> & { runtimeId: string };
  /**
   * The agent's own default has no model. `effort` is the one that the person chose before, where the
   * new model offers it.
   */
  onChange(choice: ModelChoice, model: AgentModel | undefined, effort: string | undefined): void;
  /** Absent where the page offers no effort. */
  onEffort?(effort: string): void;
  /** What the agent may do: the same few names for every agent, from the least to the most. Absent where the page offers no choice of it. */
  access?: { presets: readonly AgentExecutionPolicyPreset[]; /** None where the settings match no preset. */ selected: AgentExecutionPolicyPreset | undefined; onChange(preset: AgentExecutionPolicyPreset): void } | undefined;
  /** The effort without a choice, where it is not the model's own. */
  defaultEffort?(model: AgentModel): string | undefined;
  limits?: ModelLimits;
  /** What it says without a model, where that is not the agent's own default. */
  none?: string | undefined;
  /** Having no model of its own is a choice too, and the first row. */
  onNone?(): void;
  /** Nothing beside the control says why what is chosen cannot run, so the control does. */
  marks?: true;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  side?: 'top' | 'bottom';
  /** Said on the control, not in the menu: it is no choice. */
  note?: string;
  onReading?(state: ModelReading): void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const shown = open ?? ownOpen;
  const show = (next: boolean) => { setOwnOpen(next); onOpenChange?.(next); };
  const [reading, setReading] = useState<{ runtimeId: string; failed?: true }>();
  const openConnections = useOpenConnections();
  const words = modelWords(agents, value);
  const chosen = findModel(agents, value);
  const efforts = onEffort ? chosen?.supportedReasoningEfforts ?? [] : [];
  const usual = (model: AgentModel) => (defaultEffort ? defaultEffort(model) : model.defaultReasoningEffort);
  const effortNow = value.reasoningEffort || (chosen && usual(chosen));
  // The effort chosen for a model that no catalog holds now goes on with it.
  const effort = efforts.length || (onEffort && !chosen) ? effortWords(effortNow) : undefined;
  const all = modelGroups(agents, limits);
  // Agents that only need an account share one last row, where this window can connect them.
  const unconnected = openConnections ? all.filter((group) => group.unconnected) : [];
  const groups = all.filter((group) => !unconnected.includes(group));
  const blocked = marks && all.find((group) => group.runtimeId === value.runtimeId)?.note;
  // A choice stored without its provider is still that model.
  const isChosen = (model: AgentModel) => model.runtimeId === value.runtimeId && (!value.model ? !onNone && Boolean(model.isDefault) : model.model === value.model) && (!value.modelProvider || !model.modelProvider || model.modelProvider === value.modelProvider);
  const rows = new Map<string, { choice: ModelChoice; model?: AgentModel }>();
  const recent = shown ? recentModels().slice(0, RECENT) : [];

  const read = (runtimeId: string) => {
    if (!agents.discover || (reading?.runtimeId === runtimeId && !reading.failed)) return;
    setReading({ runtimeId });
    onReading?.('loading');
    void agents.discover(runtimeId).then(() => { setReading(undefined); onReading?.('idle'); }, () => { setReading({ runtimeId, failed: true }); onReading?.('failed'); });
  };
  // The chosen agent's models are read as the menu opens, where it lists them only on request.
  const readChosen = useEffectEvent(() => {
    if (groups.some((group) => group.runtimeId === value.runtimeId && group.unread)) read(value.runtimeId);
  });
  useEffect(() => { if (shown) readChosen(); }, [shown]);

  const listed = groups.map((group): ChoiceGroup => {
    // Under its agent's name its default needs no second name: "Claude default" is "Default" there.
    const nameIn = (name: string) => (name.toLocaleLowerCase() === `${group.name} default`.toLocaleLowerCase() ? 'Default' : name);
    const runtime = agents.runtimes.find((candidate) => candidate.preflight.runtime.id === group.runtimeId)!;
    const row = (model: AgentModel): Choice => {
      const id = `${model.runtimeId}/${model.modelProvider ?? ''}/${model.model}`;
      rows.set(id, { model, choice: { runtimeId: model.runtimeId, model: model.model, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}) } });
      const reason = limits?.model?.(model, runtime);
      return {
        value: id, label: nameIn(modelLabel(model).label), spoken: `${modelLabel(model).label} in ${group.name}`, finds: model.model, chosen: isChosen(model), ...(reason ? { blocked: reason } : {})
      };
    };
    const near = group.models.filter((model, index) => index < MODELS_SHOWN || isChosen(model) ||
      recent.some((choice) => choice.runtimeId === model.runtimeId && choice.model === model.model && (!choice.modelProvider || choice.modelProvider === model.modelProvider)));
    const far = group.models.filter((model) => !near.includes(model));
    const steps: Choice[] = [];
    // The chosen model is always in the list, also while its agent has not named its models.
    const missing: Choice[] = [];
    if (value.model && group.runtimeId === value.runtimeId && !group.note && !chosen) {
      const id = `${group.runtimeId}/${value.modelProvider ?? ''}/${value.model}`;
      rows.set(id, { choice: { runtimeId: group.runtimeId, model: value.model, ...(value.modelProvider ? { modelProvider: value.modelProvider } : {}) } });
      const name = modelNameOf(agents, { runtimeId: group.runtimeId, model: value.model });
      missing.push({ value: id, label: nameIn(name), spoken: `${name} in ${group.name}`, chosen: true });
    }
    const failed = reading?.failed && reading.runtimeId === group.runtimeId;
    if (group.unread && agents.discover) {
      const asked = reading?.runtimeId === group.runtimeId && !failed;
      steps.push({ value: `read:${group.runtimeId}`, label: asked ? 'Reading its models' : failed ? 'Read its models again' : 'Show its models', quiet: true });
    } else if (!group.models.length && !group.note) {
      const id = `${group.runtimeId}//`;
      rows.set(id, { choice: { runtimeId: group.runtimeId, model: '' } });
      steps.push({ value: id, label: 'Its own default', chosen: value.runtimeId === group.runtimeId && !value.model });
    }
    return {
      key: group.key, label: group.name, choices: [...missing, ...(far.length > 1 ? near : group.models).map(row), ...steps],
      ...(far.length > 1 ? { more: { label: 'More models', choices: far.map(row) } } : {}),
      ...(group.note ? { note: group.note } : failed ? { note: 'Its models could not be read' } : {})
    };
  });
  if (onNone && none) listed.unshift({ key: NONE, choices: [{ value: NONE, label: none, chosen: !value.model }] });
  if (unconnected.length) {
    listed.push({ key: CONNECT, choices: [{ value: CONNECT, quiet: true, label: unconnected.length === 1 ? `Connect ${unconnected[0]!.name}` : 'Connect an agent' }] });
  }

  const choose = (id: string) => {
    if (id === CONNECT) return openConnections?.(unconnected[0]!.runtimeId);
    if (id === NONE) return onNone?.();
    if (reads(id)) return read(id.slice('read:'.length));
    const row = rows.get(id);
    if (!row) return undefined;
    if (row.choice.model) rememberModel(row.choice);
    return onChange(row.choice, row.model, keptReasoningEffort(row.model, value.reasoningEffort, chosen && usual(chosen)));
  };
  const shows = (!value.model && none) || words.shown;
  const offered = access ? offeredPresets(access.presets, access.selected) : [];
  const allowed = access ? access.selected?.label ?? 'Own access' : undefined;
  const further = access && !asksPerson(access.selected) ? allowed!.toLocaleLowerCase() : undefined;
  // A long name of a model is cut before the access is.
  const spoken = `${label}: ${shows === words.shown ? words.spoken : shows}${effort ? `, effort ${effort}` : ''}${allowed ? `, access ${allowed}` : ''}`;
  return (
    <Picker label={label} open={shown} onOpenChange={show} side={side} width={look === 'field' ? 'field' : 'wide'} groups={listed} onChoose={choose} keepsOpen={reads} search={{ placeholder: 'Find a model' }} empty="No agent can do this"
      trigger={<PickerControl look={look} label={spoken} value={further ? `${shows},` : shows} more={further ?? (access ? undefined : effort)} blocked={Boolean(blocked)} aria-expanded={shown} aria-busy={(reading && !reading.failed) || undefined}
        disabled={disabled || agents.runtimes.length === 0} />}
      {...(blocked || note ? { tooltip: blocked || note } : {})}
      steps={[
        ...(efforts.length > 1 ? [{
          label: 'Effort', now: effort ?? 'Default', onChoose: onEffort!,
          choices: efforts.map((item) => ({ value: item, label: effortWords(item)!, chosen: item === effortNow }))
        }] : []),
        ...(offered.length > 1 ? [{
          label: 'Access', now: allowed!, onChoose: (id: string) => access!.onChange(offered.find((preset) => preset.id === id)!),
          choices: offered.map((preset) => {
            const refused = preset !== access!.selected && presetRefusal(preset, chosen);
            return { value: preset.id, label: preset.label, detail: preset.description, chosen: preset === access!.selected, ...(refused ? { blocked: 'Not with this model' } : {}) };
          })
        }] : [])
      ]} />
  );
}
