import { useEffect, useEffectEvent, useState } from 'react';
import type { AgentExecutionSettings, AgentModel } from '../../shared/contracts';
import { keptReasoningEffort } from '../model/agentExecutionSettings';
import { effortWords, findModel, modelGroups, modelLabel, modelWords, MODELS_SHOWN, type AgentCatalog, type ModelChoice, type ModelLimits } from '../model/chat/chatAgents';
import type { Choice, ChoiceGroup } from './ChoiceList';
import { Icon } from './Icon';
import { Picker } from './Picker';
import { recentModels, rememberModel } from './recentModels';
import { useOpenConnections } from './useConnections';

/** The agents of a page, and how it reads the models of one that names them only when asked. */
export interface ModelAgents extends AgentCatalog {
  discover?(runtimeId: string): Promise<void>;
}

export type ModelReading = 'idle' | 'loading' | 'failed';

const RECENT = 3;
const CONNECT = 'connect';
/** Reading an agent's models is a step inside the menu. */
const reads = (id: string) => id.startsWith('read:');

/**
 * The one control for an agent, its model and its effort. Each agent shows its first models in its own
 * order, what is chosen and what the person used last; the others stand behind one row.
 */
export function ModelMenu({ label = 'Model', look = 'chip', agents, value, onChange, onEffort, defaultEffort, limits, none, marks, disabled = false, open, onOpenChange, side = 'top', note, onReading }: {
  label?: string;
  /** A chip in a row of tools, or a field beside its name. */
  look?: 'chip' | 'field';
  agents: ModelAgents;
  value: Pick<AgentExecutionSettings, 'model' | 'modelProvider' | 'reasoningEffort'> & { runtimeId: string };
  /**
   * The agent's own default has no model. `effort` is the one that the person chose before, where the
   * new model offers it.
   */
  onChange(choice: ModelChoice, model: AgentModel | undefined, effort: string | undefined): void;
  /** Absent where the page offers no effort. */
  onEffort?(effort: string): void;
  /** The effort without a choice, where it is not the model's own. */
  defaultEffort?(model: AgentModel): string | undefined;
  limits?: ModelLimits;
  /** What it says without a model, where that is not the agent's own default. */
  none?: string | undefined;
  /** Nothing beside the control says why what is chosen cannot run, so the control does. */
  marks?: true;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  side?: 'top' | 'bottom';
  /** A quiet line under the choices. */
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
  const effort = efforts.length ? effortWords(effortNow) : undefined;
  const all = modelGroups(agents, limits);
  // Agents that only need an account share one last row, where this window can connect them.
  const unconnected = openConnections ? all.filter((group) => group.unconnected) : [];
  const groups = all.filter((group) => !unconnected.includes(group));
  const blocked = marks && all.find((group) => group.runtimeId === value.runtimeId)?.note;
  // A choice stored without its provider is still that model.
  const isChosen = (model: AgentModel) => model.runtimeId === value.runtimeId && model.model === value.model && (!value.modelProvider || !model.modelProvider || model.modelProvider === value.modelProvider);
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
    const runtime = agents.runtimes.find((candidate) => candidate.preflight.runtime.id === group.runtimeId)!;
    const row = (model: AgentModel): Choice => {
      const id = `${model.runtimeId}/${model.modelProvider ?? ''}/${model.model}`;
      rows.set(id, { model, choice: { runtimeId: model.runtimeId, model: model.model, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}) } });
      const reason = limits?.model?.(model, runtime);
      return {
        value: id, label: modelLabel(model).label, spoken: `${modelLabel(model).label} in ${group.name}`, finds: model.model, chosen: isChosen(model),
        ...(model.isDefault && group.models.length > 1 && !/\bdefault\b/iu.test(modelLabel(model).label) ? { note: 'Default' } : {}), ...(reason ? { blocked: reason } : {})
      };
    };
    const near = group.models.filter((model, index) => index < MODELS_SHOWN || isChosen(model) ||
      recent.some((choice) => choice.runtimeId === model.runtimeId && choice.model === model.model && (!choice.modelProvider || choice.modelProvider === model.modelProvider)));
    const far = group.models.filter((model) => !near.includes(model));
    const steps: Choice[] = [];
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
      key: group.key, label: group.name, choices: [...(far.length > 1 ? near : group.models).map(row), ...steps],
      ...(far.length > 1 ? { more: { label: 'More models', choices: far.map(row) } } : {}),
      ...(group.note ? { note: group.note } : failed ? { note: 'Its models could not be read' } : {})
    };
  });
  if (unconnected.length) {
    listed.push({ key: CONNECT, apart: true, choices: [{ value: CONNECT, label: unconnected.length === 1 ? `Connect ${unconnected[0]!.name}` : 'Connect an agent' }] });
  }

  const choose = (id: string) => {
    if (id === CONNECT) return openConnections?.(unconnected[0]!.runtimeId);
    if (reads(id)) return read(id.slice('read:'.length));
    const row = rows.get(id);
    if (!row) return undefined;
    if (row.choice.model) rememberModel(row.choice);
    return onChange(row.choice, row.model, keptReasoningEffort(row.model, value.reasoningEffort, chosen && usual(chosen)));
  };
  const shows = (!value.model && none) || words.shown;
  const spoken = `${label}: ${shows === words.shown ? words.spoken : shows}${effort ? `, effort ${effort}` : ''}`;
  const trigger = (
    <button type="button" className={look === 'chip' ? 'tm-chip' : 'tm-select'} aria-label={spoken} aria-expanded={shown} disabled={disabled || agents.runtimes.length === 0} data-tone={blocked ? 'blocked' : undefined}
      aria-busy={(reading && !reading.failed) || undefined}>
      <span className={look === 'chip' ? 'tm-chip__words' : 'tm-select__value'}><span>{shows}</span></span>
      {effort ? <span className="tm-chip__more">{effort}</span> : null}
      <Icon name="chevron-down" size={13} />
    </button>
  );
  return (
    <Picker label={label} open={shown} onOpenChange={show} side={side} width="wide" groups={listed} onChoose={choose} keepsOpen={reads} search={{ placeholder: 'Find a model' }} empty="No agent can do this"
      trigger={trigger} {...(blocked ? { tooltip: blocked } : {})}
      foot={efforts.length > 1 || note ? <>
        {efforts.length > 1 ? <EffortChoice efforts={efforts} value={effortNow} onChange={onEffort!} /> : null}
        {note ? <p className="tm-menu__foot">{note}</p> : null}
      </> : undefined} />
  );
}

function EffortChoice({ efforts, value, onChange }: { efforts: readonly string[]; value?: string; onChange(value: string): void }) {
  return (
    <div className="tm-model-effort">
    <span aria-hidden="true">Effort</span>
    <div role="radiogroup" aria-label="Effort" onKeyDown={(event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll('button')];
      const next = buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + step + buttons.length) % buttons.length];
      next?.focus();
      next?.click();
    }}>
      {efforts.map((effort) => (
        <button key={effort} type="button" role="radio" aria-checked={effort === value} tabIndex={effort === value || (!value && effort === efforts[0]) ? 0 : -1} onClick={() => onChange(effort)}>
          {effortWords(effort)}
        </button>
      ))}
    </div>
    </div>
  );
}
