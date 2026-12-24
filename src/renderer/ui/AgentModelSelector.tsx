import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { Brain, Check, ChevronDown, Gauge, RefreshCw, Search, X } from 'lucide-react';
import type { AgentModel, AgentRuntimeState } from '../../shared/contracts';
import type { ConnectionSummary } from '../../shared/connections';
import { formatReasoningEffort, keptReasoningEffort } from '../model/agentExecutionSettings';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import {
  connectionRuntimeIds,
  connectionRuntimeState,
  modelConnectionId,
  namedConnection,
  sourceView,
  type ActiveConnections
} from '../model/connections';
import { runtimeReadinessView } from '../model/runtimeReadiness';
import { ActionMenu } from './ActionMenu';
import { usePresence } from './presence';
import { Tooltip } from './Tooltip';
import { useOpenConnections } from './useConnections';

export type ModelDiscoveryStatus = 'idle' | 'loading' | 'failed';

interface AgentModelSelectorProps {
  label: string;
  runtimeId: string;
  modelId: string;
  reasoningEffort?: string;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  /**
   * The connections a runtime's models are grouped by: This computer's, or on a runner's task
   * the person's own there beside the team's account. A runtime that has them is its
   * agent's group, offering its active source's models and saying what that bills. Absent, by runtime.
   */
  connections?: readonly ConnectionSummary[];
  /** Each agent's active source, by runtime id; one never chosen is the person's own login. */
  activeConnections?: ActiveConnections;
  /** Each connection's catalog: its models and its own readiness, which gate its group. */
  catalogs?: readonly ConnectionCatalog[];
  /** The connection the turn names; absent, its runtime's active source. */
  connectionId?: string;
  disabled?: boolean;
  presentation?: 'full' | 'compact';
  fallbackSummary?: string;
  selectionUnavailable?: boolean;
  showSelectionError?: boolean;
  selectionUnavailableMessage?: string;
  showRuntimeLabel?: boolean;
  /** The form says why the selected agent or its source cannot run, so the trigger does not mark it again. */
  runtimeStated?: boolean;
  runtimeUnavailableReason?(runtime: AgentRuntimeState): string | undefined;
  modelUnavailableReason?(
    model: AgentModel,
    runtime: AgentRuntimeState
  ): string | undefined;
  onDiscoverModels?(runtimeId: string): Promise<void>;
  onDiscoveryStatusChange?(status: ModelDiscoveryStatus): void;
  /**
   * A model is chosen on its agent's active source: the choice names no connection.
   * `reasoningEffort`: the effort the person chose, where the new model offers it (`keptReasoningEffort`).
   */
  onSelectionChange(runtimeId: string, modelId: string, reasoningEffort: string | undefined): void;
  onReasoningEffortChange?(value: string): void;
  /** The effort shown when none is chosen, where it is not the model's own default: a Design's. */
  defaultReasoningEffort?(model: AgentModel): string | undefined;
}

interface DiscoveryState {
  runtimeId: string;
  status: Exclude<ModelDiscoveryStatus, 'idle'> | 'resolved';
}

/** `connect`: a connection that is not connected, which opens Settings › Agents. */
type PickerOptionKind = 'model' | 'provider-default' | 'discovery' | 'connect';

interface PickerOption {
  id: string;
  kind: PickerOptionKind;
  runtime: AgentRuntimeState;
  model?: AgentModel;
  /** The group's connection, where the picker groups by connection. */
  connection?: ConnectionSummary;
  /** A connect line's words. */
  label?: string;
  selected: boolean;
  meta: string;
  title: string;
  unavailableReason?: string;
}

interface PickerGroup {
  /** The connection's id, or the runtime's where its models are not grouped by connection. */
  key: string;
  /** The agent it is named for. */
  runtimeId: string;
  label: string;
  meta: string;
  options: PickerOption[];
}

const MODEL_MENU_GAP = 6;
const NO_ACTIVE: ActiveConnections = {};
const MODEL_MENU_MIN_HEIGHT = 152;
const MODEL_MENU_MAX_HEIGHT = 320;
const MODEL_MENU_WIDTH = 260;

/**
 * Shared renderer palette for runtime-owned model and reasoning choices.
 * It retains only transient menu state: provider adapters own catalog scope,
 * caching, and invalidation, and discovery starts only from an explicit action.
 */
export function AgentModelSelector({
  label,
  runtimeId,
  modelId,
  reasoningEffort = '',
  models,
  runtimes,
  connections,
  activeConnections = NO_ACTIVE,
  catalogs,
  connectionId,
  disabled = false,
  presentation = 'full',
  fallbackSummary,
  selectionUnavailable = false,
  showSelectionError = true,
  selectionUnavailableMessage = 'Choose an available provider and model.',
  showRuntimeLabel = true,
  runtimeStated = false,
  runtimeUnavailableReason,
  modelUnavailableReason,
  onDiscoverModels,
  onDiscoveryStatusChange,
  onSelectionChange,
  onReasoningEffortChange,
  defaultReasoningEffort = (model) => model.defaultReasoningEffort
}: AgentModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const menu = usePresence(open);
  const [query, setQuery] = useState('');
  const [activeOptionId, setActiveOptionId] = useState<string>();
  const [discovery, setDiscovery] = useState<DiscoveryState>();
  const [menuGeometry, setMenuGeometry] = useState<{
    maxHeight: number;
    width: number;
    alignRight: boolean;
    placement: 'bottom' | 'top';
  }>();
  const popupId = useId();
  const listboxId = `${popupId}-listbox`;
  const selectionErrorId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const discoveryRevisionRef = useRef(0);
  const mountedRef = useRef(true);
  // The source the turn runs on, where the picker groups this runtime by its source: the runtime as
  // a turn on it meets it, with that source's own readiness.
  const selectedConnection = connections && connectionRuntimeIds(connections).has(runtimeId)
    ? namedConnection(connections, runtimeId, connectionId, activeConnections)
    : undefined;
  const runtimeState = runtimes.find(
    (runtime) => runtime.preflight.runtime.id === runtimeId
  );
  const selectedRuntime = runtimeState
    ? connectionRuntimeState(runtimeState, selectedConnection, catalogs?.find((catalog) => catalog.connectionId === selectedConnection?.id))
    : undefined;
  const selectedRuntimeReadiness = runtimeReadinessView(selectedRuntime);
  const selectedRuntimeUnavailableReason = selectedRuntime
    ? runtimeUnavailableReason?.(selectedRuntime) ??
      (!selectedRuntimeReadiness.canStart
        ? selectedRuntimeReadiness.detail
        : undefined)
    : undefined;
  const openConnections = useOpenConnections();
  const selectedConnectionUnavailable = selectedConnection && selectedConnection.state !== 'connected' && runtimeState
    ? sourceView(selectedConnection, runtimeState.preflight.runtime).line.join(' ') || `Connect ${runtimeState.preflight.runtime.displayName}`
    : undefined;
  const runtimeModels = selectedRuntime
    ? models.filter((model) => model.runtimeId === runtimeId)
    : [];
  const selectedModel = (selectedConnection
    ? runtimeModels.find((model) => model.id === modelId && modelConnectionId(model) === selectedConnection.id)
    : undefined) ?? runtimeModels.find((model) => model.id === modelId);
  const efforts = selectedModel
    ? [
        ...new Set(
          [
            ...selectedModel.supportedReasoningEfforts,
            selectedModel.defaultReasoningEffort,
            reasoningEffort
          ].filter((effort): effort is string => Boolean(effort))
        )
      ]
    : [];
  const includesProviderDefaultReasoning =
    selectedModel?.defaultReasoningEffort === undefined;
  const reasoningChoiceCount =
    efforts.length + (includesProviderDefaultReasoning ? 1 : 0);
  const pickerGroups = buildPickerGroups({
    popupId,
    query,
    runtimeId,
    modelId,
    models,
    runtimes,
    ...(connections ? { connections } : {}),
    activeConnections,
    ...(catalogs ? { catalogs } : {}),
    ...(connectionId ? { connectionId } : {}),
    connectable: Boolean(openConnections),
    discovery,
    runtimeUnavailableReason,
    modelUnavailableReason
  });
  const interactiveOptions = pickerGroups.flatMap((group) =>
    group.options.filter((option) => !option.unavailableReason)
  );
  const interactiveOptionIds = interactiveOptions
    .map((option) => option.id)
    .join('\u0000');
  const defaultActiveOptionId =
    interactiveOptions.find((option) => option.selected)?.id ??
    interactiveOptions[0]?.id;
  const resolvedDiscoveryOptionId =
    discovery?.status === 'resolved'
      ? pickerGroups
          .find((group) => group.runtimeId === discovery.runtimeId)
          ?.options.find(
            (option) => option.kind !== 'discovery' && !option.unavailableReason
          )?.id
      : undefined;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discoveryRevisionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    if (disabled) {
      setOpen(false);
      setQuery('');
      setActiveOptionId(undefined);
      return undefined;
    }

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
        setActiveOptionId(undefined);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () =>
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [disabled, open]);

  useEffect(() => {
    if (open) {
      queueMicrotask(() => searchRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setActiveOptionId((current) => {
      if (current && interactiveOptionIds.split('\u0000').includes(current)) {
        return current;
      }
      return defaultActiveOptionId;
    });
  }, [defaultActiveOptionId, interactiveOptionIds, open, query]);

  useLayoutEffect(() => {
    if (!open || discovery?.status !== 'resolved') return;
    if (resolvedDiscoveryOptionId) {
      setActiveOptionId(resolvedDiscoveryOptionId);
    }
    setDiscovery(undefined);
  }, [discovery?.status, open, resolvedDiscoveryOptionId]);

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeOptionId, open]);

  useLayoutEffect(() => {
    if (!open) return undefined;

    const updateMenuGeometry = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const triggerRect = trigger.getBoundingClientRect();
      const scrollBoundary = findScrollableAncestor(trigger);
      const boundaryRect = scrollBoundary?.getBoundingClientRect();
      setMenuGeometry(
        agentModelMenuGeometry({
          trigger: triggerRect,
          boundary: boundaryRect ?? {
            top: 8,
            right: window.innerWidth - 8,
            bottom: window.innerHeight - 8,
            left: 8
          }
        })
      );
    };

    const closeOnAnchoredScroll = (event: Event) => {
      const trigger = triggerRef.current;
      const target = event.target;
      if (
        trigger &&
        (target === document || (target instanceof Node && target.contains(trigger)))
      ) {
        setOpen(false);
        setQuery('');
        setActiveOptionId(undefined);
      }
    };

    updateMenuGeometry();
    window.addEventListener('resize', updateMenuGeometry);
    document.addEventListener('scroll', closeOnAnchoredScroll, true);
    return () => {
      window.removeEventListener('resize', updateMenuGeometry);
      document.removeEventListener('scroll', closeOnAnchoredScroll, true);
    };
  }, [open]);

  const clearDiscovery = () => {
    discoveryRevisionRef.current += 1;
    setDiscovery(undefined);
    onDiscoveryStatusChange?.('idle');
  };

  const discover = async (runtime: AgentRuntimeState) => {
    if (!onDiscoverModels || discovery?.status === 'loading') {
      return;
    }
    const nextRuntimeId = runtime.preflight.runtime.id;
    const revision = ++discoveryRevisionRef.current;
    setDiscovery({ runtimeId: nextRuntimeId, status: 'loading' });
    onDiscoveryStatusChange?.('loading');
    try {
      await onDiscoverModels(nextRuntimeId);
      if (!mountedRef.current || discoveryRevisionRef.current !== revision) {
        return;
      }
      setDiscovery({ runtimeId: nextRuntimeId, status: 'resolved' });
      onDiscoveryStatusChange?.('idle');
    } catch {
      if (!mountedRef.current || discoveryRevisionRef.current !== revision) {
        return;
      }
      setDiscovery({ runtimeId: nextRuntimeId, status: 'failed' });
      onDiscoveryStatusChange?.('failed');
    }
  };

  const closeMenu = (returnFocus: boolean) => {
    setOpen(false);
    setQuery('');
    setActiveOptionId(undefined);
    if (returnFocus) queueMicrotask(() => triggerRef.current?.focus());
  };

  const openMenu = () => {
    setQuery('');
    setActiveOptionId(undefined);
    setOpen(true);
  };

  const choose = async (option: PickerOption) => {
    if (option.unavailableReason) return;
    if (option.kind === 'connect') {
      closeMenu(false);
      openConnections?.();
      return;
    }
    if (option.kind === 'discovery') {
      setActiveOptionId(option.id);
      await discover(option.runtime);
      return;
    }
    onSelectionChange(option.runtime.preflight.runtime.id, option.model?.id ?? '',
      keptReasoningEffort(option.model, reasoningEffort, selectedModel && defaultReasoningEffort(selectedModel)));
    clearDiscovery();
    closeMenu(true);
  };

  const moveActiveOption = (direction: -1 | 1) => {
    if (interactiveOptions.length === 0) return;
    const currentIndex = interactiveOptions.findIndex(
      (option) => option.id === activeOptionId
    );
    const nextIndex =
      currentIndex < 0
        ? 0
        : Math.max(
            0,
            Math.min(interactiveOptions.length - 1, currentIndex + direction)
          );
    setActiveOptionId(interactiveOptions[nextIndex]?.id);
  };

  const activateCurrentOption = () => {
    const option = interactiveOptions.find(
      (candidate) => candidate.id === activeOptionId
    );
    if (option) void choose(option);
  };

  const handlePickerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if (event.target !== triggerRef.current) return;
      if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      openMenu();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveOption(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activateCurrentOption();
    }
  };

  const triggerSummary =
    selectedModel?.displayName ??
    fallbackSummary ??
    selectedRuntime?.preflight.runtime.displayName ??
    'No agent available';
  // The model, then the agent it runs on; with no model chosen, the agent alone.
  const triggerDetails = selectedRuntime
    ? triggerSummary === selectedRuntime.preflight.runtime.displayName ? triggerSummary
      : `${triggerSummary} via ${selectedRuntime.preflight.runtime.displayName}`
    : runtimeId
      ? `${triggerSummary} via ${runtimeId}`
      : triggerSummary;

  return (
    <div
      className={`tm-agent-console tm-agent-console--${presentation}`}
      ref={rootRef}
    >
      <div
        className={`tm-agent-console__row tm-agent-console__row--agent ${
          showRuntimeLabel ? '' : 'tm-agent-console__row--agent-unlabelled'
        }`}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            closeMenu(false);
          }
        }}
        onKeyDown={handlePickerKeyDown}
      >
        {showRuntimeLabel ? (
          <span className="tm-agent-console__label">Model</span>
        ) : null}
        <Tooltip label={selectedRuntimeUnavailableReason ?? selectedConnectionUnavailable ?? triggerDetails}>
          <button
            ref={triggerRef}
            type="button"
            className={`tm-agent-console__trigger ${
              (discovery?.runtimeId === runtimeId && discovery.status === 'failed') ||
              selectedRuntime?.preflight.readiness.checks.modelCatalog === 'FAILED' ||
              ((selectedRuntimeUnavailableReason || selectedConnectionUnavailable) && !runtimeStated) ||
              selectionUnavailable
                ? 'tm-agent-console__trigger--error'
                : ''
            }`}
            aria-label={`${label}: ${triggerDetails}`}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-busy={
              discovery?.runtimeId === runtimeId && discovery.status === 'loading'
            }
            aria-invalid={selectionUnavailable || undefined}
            aria-describedby={
              selectionUnavailable && showSelectionError
                ? selectionErrorId
                : undefined
            }
            disabled={disabled || runtimes.length === 0}
            onClick={() => (open ? closeMenu(false) : openMenu())}
          >
            {/* A composer chip leads with its mark, like Access and Profile; a narrow composer shows the mark alone. */}
            <Brain className="tm-agent-console__chip-icon" size={13} aria-hidden="true" />
            <span className="tm-agent-console__summary">{triggerSummary}</span>
            <ChevronDown className="tm-agent-console__chevron" aria-hidden="true" size={13} />
          </button>
        </Tooltip>

        <div
          id={popupId}
          className={`tm-agent-console__menu ${
            menuGeometry?.placement === 'top' ? 'tm-agent-console__menu--top' : ''
          } ${menuGeometry?.alignRight ? 'tm-agent-console__menu--right' : ''}`}
          {...menu.props}
          hidden={!menu.mounted}
          style={
            menuGeometry
              ? {
                  maxHeight: `${menuGeometry.maxHeight}px`,
                  width: `${menuGeometry.width}px`
                }
              : undefined
          }
        >
          <div className="tm-agent-console__search">
            <Search aria-hidden="true" size={13} />
            <input
              ref={searchRef}
              type="text"
              role="combobox"
              value={query}
              aria-label="Search models and providers"
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-expanded={open}
              aria-activedescendant={activeOptionId}
              placeholder="Search models and providers"
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveOptionId(undefined);
              }}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  setActiveOptionId(undefined);
                  searchRef.current?.focus();
                }}
              >
                <X aria-hidden="true" size={13} />
              </button>
            ) : null}
          </div>

          <div
            id={listboxId}
            className="tm-agent-console__list"
            role="listbox"
            aria-label="Models by provider"
          >
            {pickerGroups.map((group) => (
              <div
                className="tm-agent-console__group"
                role="presentation"
                key={group.key}
              >
                {group.label ? <div
                  className="tm-agent-console__group-title"
                  role="presentation"
                >
                  <span>{group.label}</span>
                  {group.meta ? <span>{group.meta}</span> : null}
                </div> : null}
                {group.options.map((option) => {
                  const active = option.id === activeOptionId;
                  const discoveryFailed =
                    option.kind === 'discovery' &&
                    ((discovery?.runtimeId ===
                      option.runtime.preflight.runtime.id &&
                      discovery.status === 'failed') ||
                      option.runtime.preflight.readiness.checks.modelCatalog ===
                        'FAILED');
                  const discoveryLoading =
                    option.kind === 'discovery' &&
                    discovery?.runtimeId ===
                      option.runtime.preflight.runtime.id &&
                    discovery.status === 'loading';
                  const optionLabel =
                    option.kind === 'connect'
                      ? option.label ?? ''
                      : option.kind === 'discovery'
                      ? discoveryLoading
                        ? 'Loading models…'
                        : discoveryFailed
                          ? 'Retry model discovery'
                          : 'Load models'
                      : option.model?.displayName ?? 'Default model';
                  const optionDisabled =
                    Boolean(option.unavailableReason) || discoveryLoading;
                  return (
                    <button
                      type="button"
                      id={option.id}
                      role="option"
                      tabIndex={-1}
                      aria-selected={option.selected}
                      aria-disabled={optionDisabled}
                      aria-busy={discoveryLoading || undefined}
                      disabled={optionDisabled}
                      aria-label={option.kind === 'connect' ? `${optionLabel}${
                        option.unavailableReason ? '' : '. Open Settings, Agents'}` : `${optionLabel} via ${group.label}${
                        option.unavailableReason
                          ? `, unavailable. ${option.unavailableReason}`
                          : ''
                      }`}
                      className={`tm-agent-console__option ${
                        active ? 'is-active' : ''
                      } ${
                        option.kind === 'discovery'
                          ? 'tm-agent-console__option--discovery'
                          : ''
                      } ${discoveryFailed ? 'tm-agent-console__option--error' : ''}`}
                      key={option.id}
                      title={option.title}
                      onMouseMove={() => {
                        if (!optionDisabled) setActiveOptionId(option.id);
                      }}
                      onClick={() => void choose(option)}
                    >
                      <span className="tm-agent-console__option-name">
                        {option.kind === 'discovery' ? (
                          <RefreshCw
                            aria-hidden="true"
                            size={13}
                          />
                        ) : null}
                        <span>{optionLabel}</span>
                      </span>
                      <span className="tm-agent-console__option-meta">
                        {option.meta}
                      </span>
                      <span className="tm-agent-console__check" aria-hidden="true">
                        {option.selected ? <CheckIcon /> : null}
                      </span>
                      {option.kind === 'discovery' && discoveryFailed ? (
                        <small className="tm-agent-console__option-detail">
                          Could not load models. Check the connection and try again.
                        </small>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
            {runtimes.length === 0 ? (
              <div className="tm-agent-console__empty" role="presentation">
                No agent supports this operation.
              </div>
            ) : pickerGroups.length === 0 ? (
              <div className="tm-agent-console__empty" role="presentation">
                {query
                  ? `No model matches “${query}”. Search matches model and provider names.`
                  : 'No models available.'}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {selectionUnavailable && showSelectionError ? (
        <small
          id={selectionErrorId}
          className="tm-agent-console__selection-error"
          role="status"
        >
          {selectionUnavailableMessage}
        </small>
      ) : null}

      {onReasoningEffortChange && efforts.length > 0 ? (
        <div className="tm-agent-console__row">
          <span className="tm-agent-console__label">Reasoning</span>
          {/* The one segmented control (DESIGN.md 10), filling the row. */}
          <div
            className="segmented segmented--fill tm-agent-console__reasoning"
            role="group"
            aria-label={`${label} reasoning`}
            data-many-options={reasoningChoiceCount > 4 || undefined}
          >
            <div className="tm-agent-console__reasoning-options">
              {includesProviderDefaultReasoning ? (
                <button
                  type="button"
                  className={`segmented__btn${reasoningEffort === '' ? ' is-selected' : ''}`}
                  aria-pressed={reasoningEffort === ''}
                  aria-label="Default reasoning"
                  disabled={disabled}
                  onClick={() => onReasoningEffortChange('')}
                >
                  <span />
                  <ReasoningLabel label="Default" compactLabel="Auto" />
                </button>
              ) : null}
              {efforts.map((effort) => (
                <button
                  type="button"
                  className={`segmented__btn${effort === reasoningEffort ? ' is-selected' : ''}`}
                  aria-pressed={effort === reasoningEffort}
                  aria-label={`${formatReasoningEffort(effort)} reasoning`}
                  disabled={disabled}
                  key={effort}
                  onClick={() => onReasoningEffortChange(effort)}
                >
                  <span />
                  <ReasoningLabel
                    label={formatReasoningEffort(effort)}
                    compactLabel={compactReasoningEffort(effort)}
                  />
                </button>
              ))}
            </div>
            {/* Where the choices do not fit as a row, they are a menu. */}
            <ActionMenu
              className="tm-agent-console__reasoning-menu"
              label={`${label} reasoning effort: ${reasoningEffort ? formatReasoningEffort(reasoningEffort) : 'Default'}`}
              tooltip="Reasoning effort"
              selection="single"
              side="top"
              align="start"
              disabled={disabled}
              trigger={<>
                <Gauge className="tm-agent-console__chip-icon" size={13} aria-hidden="true" />
                <span className="tm-agent-console__chip-label">{reasoningEffort ? formatReasoningEffort(reasoningEffort) : 'Default'}</span>
                <ChevronDown className="tm-agent-console__chip-chevron" size={13} aria-hidden="true" />
              </>}
              items={[
                ...(includesProviderDefaultReasoning
                  ? [{ id: 'provider-default', label: 'Default', pressed: reasoningEffort === '', onSelect: () => onReasoningEffortChange('') }]
                  : []),
                ...efforts.map((effort) => ({
                  id: effort,
                  label: formatReasoningEffort(effort),
                  pressed: effort === reasoningEffort,
                  onSelect: () => onReasoningEffortChange(effort)
                }))
              ]}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function compactReasoningEffort(effort: string): string {
  const label = formatReasoningEffort(effort);
  return label === 'Medium' ? 'Med' : label;
}

function ReasoningLabel({
  label,
  compactLabel
}: {
  label: string;
  compactLabel: string;
}) {
  return (
    <small>
      <span className="tm-agent-console__reasoning-label--full">{label}</span>
      <span className="tm-agent-console__reasoning-label--compact">
        {compactLabel}
      </span>
    </small>
  );
}

function buildPickerGroups(input: {
  popupId: string;
  query: string;
  runtimeId: string;
  modelId: string;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  connections?: readonly ConnectionSummary[];
  activeConnections: ActiveConnections;
  catalogs?: readonly ConnectionCatalog[];
  connectionId?: string;
  /** An agent with no usable source links to Settings › Agents. */
  connectable: boolean;
  discovery?: DiscoveryState;
  runtimeUnavailableReason?(runtime: AgentRuntimeState): string | undefined;
  modelUnavailableReason?(
    model: AgentModel,
    runtime: AgentRuntimeState
  ): string | undefined;
}): PickerGroup[] {
  const query = input.query.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(query);
  const byConnection = connectionRuntimeIds(input.connections);

  const groupOf = (runtimeState: AgentRuntimeState, connection?: ConnectionSummary): PickerGroup[] => {
    // A person's connection is gated on its own readiness and offers its own catalog's models; the
    // runtime's readiness and its Load models are its system login's.
    const runtime = connectionRuntimeState(runtimeState, connection,
      input.catalogs?.find((catalog) => catalog.connectionId === connection?.id));
    const personConnection = Boolean(connection && connection.kind !== 'system');
    const runtimeId = runtime.preflight.runtime.id;
    const runtimeName = runtime.preflight.runtime.displayName;
    const key = connection?.id ?? runtimeId;
    // A group is named for its agent; what pays is said beside it.
    const label = runtimeName;
    const readiness = runtimeReadinessView(runtime);
    const runtimeUnavailableReason =
      input.runtimeUnavailableReason?.(runtime) ??
      (!readiness.canStart ? readiness.detail : undefined);
    const providerMatches = query.length === 0 || matches(label) || matches(runtimeName);
    const needsDiscovery = modelCatalogNeedsActivation(runtime);
    const discoveryInProgress =
      input.discovery?.runtimeId === runtimeId &&
      input.discovery.status === 'loading';
    const showDiscoveryOption = !personConnection && (needsDiscovery || discoveryInProgress);
    const chosen = runtimeId === input.runtimeId;
    const candidateModels = input.models
      .filter(
        (model) =>
          model.runtimeId === runtimeId &&
          (!connection || modelConnectionId(model) === connection.id) &&
          (!model.hidden || (model.id === input.modelId && chosen))
      )
      .map((model, catalogIndex) => ({
        model,
        catalogIndex,
        unavailableReason:
          runtimeUnavailableReason ?? input.modelUnavailableReason?.(model, runtime)
      }))
      .filter(({ model }) => providerMatches || matches(model.displayName))
      .sort((left, right) => {
        const availabilityOrder =
          Number(Boolean(left.unavailableReason)) -
          Number(Boolean(right.unavailableReason));
        if (availabilityOrder !== 0) return availabilityOrder;
        const defaultOrder =
          Number(!left.model.isDefault) - Number(!right.model.isDefault);
        return defaultOrder !== 0
          ? defaultOrder
          : left.catalogIndex - right.catalogIndex;
      });

    if (
      (showDiscoveryOption && !providerMatches) ||
      (!providerMatches && candidateModels.length === 0)
    ) {
      return [];
    }

    const scope = connection ? { connection } : {};
    let options: PickerOption[] = [];

    if (showDiscoveryOption) {
      options = [
        {
          id: pickerOptionId(input.popupId, key, 'discovery'),
          kind: 'discovery',
          runtime,
          ...scope,
          selected: false,
          meta: '',
          title: runtimeUnavailableReason ?? `Load models from ${runtimeName}.`,
          ...(runtimeUnavailableReason
            ? { unavailableReason: runtimeUnavailableReason }
            : {})
        }
      ];
    } else if (candidateModels.length > 0) {
      options = candidateModels.map(({ model, unavailableReason }) => ({
        id: pickerOptionId(input.popupId, key, model.id),
        kind: 'model',
        runtime,
        model,
        ...scope,
        selected: chosen && model.id === input.modelId,
        meta: model.isDefault ? 'default' : '',
        title:
          unavailableReason ?? `Run ${model.displayName} through ${label}.`,
        ...(unavailableReason ? { unavailableReason } : {})
      }));
    } else if (providerMatches) {
      options = [
        {
          id: pickerOptionId(input.popupId, key, 'provider-default'),
          kind: 'provider-default',
          runtime,
          ...scope,
          selected: chosen && input.modelId === '',
          meta: '',
          title:
            runtimeUnavailableReason ??
            `Run ${label} on the model selected by the provider.`,
          ...(runtimeUnavailableReason
            ? { unavailableReason: runtimeUnavailableReason }
            : {})
        }
      ];
    }

    if (options.length === 0) return [];

    const unavailableCount = options.filter(
      (option) => option.kind === 'model' && option.unavailableReason
    ).length;
    const meta = runtimeUnavailableReason
      ? readiness.canStart
        ? 'Unavailable'
        : readiness.label
      : unavailableCount > 0
        ? `${unavailableCount} unavailable`
        : '';
    return [{ key, runtimeId, label, meta, options }];
  };

  // The agents whose source is not connected share one last line, which opens Settings › Agents:
  // it names the one agent, or says "an agent" for several.
  const unconnected = input.runtimes.flatMap((runtime) => {
    const runtimeId = runtime.preflight.runtime.id;
    if (!byConnection.has(runtimeId)) return [];
    const source = namedConnection(input.connections, runtimeId, runtimeId === input.runtimeId ? input.connectionId : undefined, input.activeConnections);
    return source && source.state !== 'connected' && (query.length === 0 || matches(runtime.preflight.runtime.displayName)) ? [{ runtime, source }] : [];
  });
  const connectGroup = (): PickerGroup[] => {
    const [first] = unconnected;
    if (!first) return [];
    const label = unconnected.length === 1 ? `Connect ${first.runtime.preflight.runtime.displayName}` : 'Connect an agent';
    const reason = unconnected.length === 1 ? sourceView(first.source, first.runtime.preflight.runtime).line.join(' ') || label : label;
    return [{
      key: 'connect', runtimeId: '', label: '', meta: '',
      options: [{
        id: pickerOptionId(input.popupId, 'connect', 'connect'), kind: 'connect', runtime: first.runtime, label,
        selected: false, meta: '', title: reason, ...(input.connectable ? {} : { unavailableReason: reason })
      }]
    }];
  };

  // One group per provider, on the source its turns run on: the one the turn names, else its active
  // source; then the runtimes that have no connections.
  return [
    ...input.runtimes.filter((runtime) => byConnection.has(runtime.preflight.runtime.id)).flatMap((runtime) => {
      const runtimeId = runtime.preflight.runtime.id;
      const source = namedConnection(input.connections, runtimeId, runtimeId === input.runtimeId ? input.connectionId : undefined, input.activeConnections);
      if (!source) return groupOf(runtime);
      return source.state === 'connected' ? groupOf(runtime, source) : [];
    }),
    ...input.runtimes.filter((runtime) => !byConnection.has(runtime.preflight.runtime.id)).flatMap((runtime) => groupOf(runtime)),
    ...connectGroup()
  ];
}

function pickerOptionId(
  popupId: string,
  runtimeId: string,
  optionId: string
): string {
  return `${popupId}-${encodeURIComponent(runtimeId)}-${encodeURIComponent(optionId)}`;
}

function findScrollableAncestor(element: HTMLElement): HTMLElement | undefined {
  let parent = element.parentElement;
  while (parent) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return parent;
    parent = parent.parentElement;
  }
  return undefined;
}

export function agentModelMenuGeometry(input: {
  trigger: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;
  boundary: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;
}): {
  maxHeight: number;
  width: number;
  alignRight: boolean;
  placement: 'bottom' | 'top';
} {
  const boundaryTop = Math.max(8, input.boundary.top);
  const boundaryBottom = input.boundary.bottom;
  const spaceAbove = Math.max(0, input.trigger.top - boundaryTop - MODEL_MENU_GAP);
  const spaceBelow = Math.max(
    0,
    boundaryBottom - input.trigger.bottom - MODEL_MENU_GAP
  );
  const placement =
    spaceBelow >= MODEL_MENU_MIN_HEIGHT
      ? 'bottom'
      : spaceAbove >= MODEL_MENU_MIN_HEIGHT
        ? 'top'
        : spaceBelow >= spaceAbove
          ? 'bottom'
          : 'top';
  const availableHeight = placement === 'bottom' ? spaceBelow : spaceAbove;
  const boundaryWidth = input.boundary.right - input.boundary.left;
  const width = Math.max(1, Math.min(MODEL_MENU_WIDTH, boundaryWidth - 16));
  return {
    placement,
    maxHeight: Math.max(
      MODEL_MENU_MIN_HEIGHT,
      Math.min(MODEL_MENU_MAX_HEIGHT, availableHeight)
    ),
    width,
    alignRight: input.trigger.left + width > input.boundary.right - 8
  };
}

function modelCatalogNeedsActivation(runtime: AgentRuntimeState): boolean {
  return (
    runtime.preflight.capabilities.modelCatalog.activation === 'EXPLICIT' &&
    runtime.preflight.readiness.checks.modelCatalog !== 'AVAILABLE'
  );
}


function CheckIcon() {
  return <Check aria-hidden="true" size={13} />;
}
