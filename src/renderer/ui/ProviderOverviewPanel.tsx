import { useMemo } from 'react';
import type {
  AgentRuntimeState,
  AgentServerInstance,
  AgentSessionRecord,
  AgentSettingsObservationRecord,
  AgentUsageSnapshotRecord,
  RunRecord,
  Task,
  UpdateAgentNativeSessionRequest
} from '../../shared/contracts';
import {
  PROVIDER_SETTING_FIELDS
} from '../model/providerSettings';
import {
  selectNativeSessionControls,
  type NativeSessionControls
} from '../model/providerNativeSession';
import { RawProviderMessage } from './RawProviderMessage';
import { DisclosureChevron } from './DisclosureChevron';
import { humanizeEnum } from './display';
import { useAction } from './useAction';

interface ProviderOverviewPanelProps {
  task: Task;
  run?: RunRecord;
  session?: AgentSessionRecord;
  usageSnapshots: AgentUsageSnapshotRecord[];
  settingsObservations: AgentSettingsObservationRecord[];
  runtimeState?: AgentRuntimeState;
  server?: AgentServerInstance;
  /** Present where the person may take the step: This computer's owner, a runner task's driver. */
  onUpdateNativeSession?(input: UpdateAgentNativeSessionRequest): Promise<void>;
  /** Why the steps wait: the task's runner is away. */
  held?: string;
}

export function ProviderOverviewPanel({
  task,
  run,
  session,
  usageSnapshots,
  settingsObservations,
  runtimeState,
  server,
  onUpdateNativeSession,
  held
}: ProviderOverviewPanelProps) {
  const runtime = runtimeState?.preflight.runtime;
  const usage = latestForSession(usageSnapshots, session?.id);
  const observations = useMemo(
    () =>
      settingsObservations
        .filter((record) => record.sessionId === session?.id)
        .sort((a, b) => b.observedAt.localeCompare(a.observedAt)),
    [session?.id, settingsObservations]
  );
  const runtimeResolution = server?.runtimeResolution;
  const rejectedRuntimeProbes =
    runtimeResolution?.probes.filter((probe) => !probe.compatible) ?? [];
  const nativeSessionControls = useMemo(
    () => selectNativeSessionControls(runtimeState?.sessionControls, session?.id),
    [runtimeState?.sessionControls, session?.id]
  );
  const hasProviderSignal = Boolean(
    runtimeState ||
      server ||
      run ||
      session ||
      usage ||
      observations.length > 0
  );

  if (!hasProviderSignal) {
    return null;
  }

  return (
    <section className="card provider-overview">
      <div className="card__header">
        <div>
          <h3>Reported by {runtime?.displayName ?? server?.runtimeId ?? task.runtimeId}</h3>
        </div>
      </div>

      <div className="provider-section">
        <h4>Runtime</h4>
        <dl className="provider-kv">
          <dt>Status</dt>
          <dd className="provider-kv__text">
            <span>
              {humanizeEnum(
                server?.status ??
                  (runtimeState
                    ? runtimeState.preflight.readiness.status
                    : 'UNKNOWN')
              )}
            </span>
          </dd>
          <dt>Integration</dt>
          <dd className="provider-kv__text">
            <span>{runtime?.displayName ?? server?.runtimeId ?? task.runtimeId}</span>
            {runtime ? (
              <small className="provider-meta">
                <span>{humanizeEnum(runtime.kind)}</span>
                <span>{humanizeEnum(runtime.transport)}</span>
              </small>
            ) : (
              <small>—</small>
            )}
          </dd>
          <dt>Account</dt>
          <dd className="provider-kv__text">
            <span>{runtimeState?.preflight.accountLabel ?? '—'}</span>
          </dd>
          <dt>Version</dt>
          <dd>
            <span>{runtimeState?.preflight.runtimeVersion ?? '—'}</span>
          </dd>
          <dt>Executable</dt>
          <dd>
            <span>{server?.executable ?? '—'}</span>
          </dd>
          <dt>Argv</dt>
          <dd>
            <span>{server?.argv.join(' ') ?? '—'}</span>
          </dd>
          <dt>Schema</dt>
          <dd>
            <span>{server?.schemaVersion ?? '—'}</span>
            <small>{server?.schemaHash ?? '—'}</small>
          </dd>
          <dt>Session</dt>
          <dd>
            <span>{session?.providerSessionId ?? '—'}</span>
          </dd>
          <dt>Raw journal</dt>
          <dd>
            <span>{server?.protocolJournalPath ?? '—'}</span>
          </dd>
          {runtimeResolution ? (
            <>
              <dt>Runtime probes</dt>
              <dd className="provider-kv__text">
                <span>{runtimeResolution.probes.length}</span>
                <small>{rejectedRuntimeProbes.length} rejected</small>
              </dd>
            </>
          ) : null}
        </dl>
        {runtimeState?.preflight.readiness.diagnostics.length ? (
          <details className="raw-provider-event">
            <summary><span className="tm-disclosure__label"><DisclosureChevron />Show runtime diagnostics</span></summary>
            {runtimeState.preflight.readiness.diagnostics.map((diagnostic) => (
              <dl
                className="provider-item-kv"
                key={`${diagnostic.code}:${diagnostic.message}:${diagnostic.detail ?? ''}`}
              >
                <dt>Code</dt>
                <dd>{diagnostic.code}</dd>
                <dt>Stage</dt>
                <dd className="provider-kv__text">{humanizeEnum(diagnostic.stage)}</dd>
                <dt>Severity</dt>
                <dd className="provider-kv__text">{humanizeEnum(diagnostic.severity)}</dd>
                <dt>Message</dt>
                <dd className="provider-kv__text">
                  {diagnostic.message}
                  {diagnostic.detail ? <small>{diagnostic.detail}</small> : null}
                </dd>
              </dl>
            ))}
          </details>
        ) : null}
        {runtimeResolution ? (
          <details className="raw-provider-event">
            <summary><span className="tm-disclosure__label"><DisclosureChevron />Show runtime resolution probes</span></summary>
            <dl className="provider-item-kv">
              <dt>Selected</dt>
              <dd>
                {runtimeResolution.selectedExecutable}
                <small>{runtimeResolution.selectedVersion ?? 'version unknown'}</small>
              </dd>
              <dt>Source</dt>
              <dd className="provider-kv__text">{humanizeEnum(runtimeResolution.selectedSource)}</dd>
              <dt>Launch</dt>
              <dd>{formatArgv(runtimeResolution.selectedLaunchArgv)}</dd>
              <dt>Required capabilities</dt>
              <dd>{runtimeResolution.requiredCapabilities.join(', ')}</dd>
            </dl>
            {runtimeResolution.probes.map((probe, index) => (
              <dl
                className="provider-item-kv"
                key={`${probe.source}:${probe.executable}:${index}`}
              >
                <dt>Candidate</dt>
                <dd>
                  {probe.executable}
                  <small>{probe.version ?? 'version unknown'}</small>
                </dd>
                <dt>Status</dt>
                <dd className="provider-kv__text">
                  {probe.compatible ? 'Compatible' : 'Rejected'}
                  <small>{humanizeEnum(probe.source)}</small>
                </dd>
                <dt>Launch</dt>
                <dd>
                  {formatArgv(probe.launchArgv)}
                  {probe.launchForm ? <small>{humanizeEnum(probe.launchForm)}</small> : null}
                </dd>
                <dt>Missing</dt>
                <dd>{formatList(probe.missingCapabilities)}</dd>
                <dt>Detail</dt>
                <dd className="provider-kv__text">{probe.detail}</dd>
              </dl>
            ))}
          </details>
        ) : null}
      </div>

      <div className="provider-section">
        <h4>Current settings</h4>
        <div className="settings-table">
          {PROVIDER_SETTING_FIELDS.map(({ key, label }) => {
            const observation = observations.find(
              (candidate) => candidate.settings[key] !== undefined
            );
            const current =
              observation?.settings[key] ??
              run?.observedSettings?.[key] ??
              run?.requestedSettings[key];
            return (
              <div className="settings-table__row" key={key}>
                <strong>{label}</strong>
                <span>{formatSetting(current)}</span>
              </div>
            );
          })}
        </div>
        {nativeSessionControls && session && runtime && onUpdateNativeSession && !held ? (
          <NativeSessionControlsPanel
            taskId={task.id}
            session={session}
            runtimeId={runtime.id}
            controls={nativeSessionControls}
            onUpdate={onUpdateNativeSession}
          />
        ) : null}
        {runtimeState?.native !== undefined ? (
          <details className="raw-provider-event">
            <summary><span className="tm-disclosure__label"><DisclosureChevron />Show runtime-native metadata</span></summary>
            <pre>{JSON.stringify(runtimeState.native, null, 2)}</pre>
          </details>
        ) : null}
      </div>

      <div className="provider-section">
        <h4>Token usage</h4>
        {usage ? (
          <>
            <div className="usage-grid">
              <UsageMetric label="Total" value={usage.total.totalTokens} />
              <UsageMetric label="Input" value={usage.total.inputTokens} />
              <UsageMetric label="Cached input" value={usage.total.cachedInputTokens} />
              <UsageMetric label="Output" value={usage.total.outputTokens} />
              <UsageMetric
                label="Reasoning output"
                value={usage.total.reasoningOutputTokens}
              />
              <UsageMetric
                label="Context window"
                value={usage.modelContextWindow}
              />
            </div>
            <RawProviderMessage taskId={task.id} reference={usage.rawMessage} />
          </>
        ) : (
          <p className="muted">No provider usage notification observed.</p>
        )}
      </div>
    </section>
  );
}

function NativeSessionControlsPanel({
  taskId,
  session,
  runtimeId,
  controls,
  onUpdate
}: {
  taskId: string;
  session: AgentSessionRecord;
  runtimeId: string;
  controls: NativeSessionControls;
  onUpdate(input: UpdateAgentNativeSessionRequest): Promise<void>;
}) {
  const update = useAction();
  const configurable = ['IDLE', 'NOT_LOADED'].includes(session.status);
  const hasControls = controls.controls.length > 0;
  if (!hasControls) return null;

  return (
    <div className="provider-native-controls">
      <div className="provider-section__heading">
        <h4>Native session controls</h4>
        {!configurable ? <small>Available while the session is idle</small> : null}
      </div>
      <div className="settings-table">
        {controls.controls.map((control) => (
          <label className="settings-table__row" key={control.id} title={control.description}>
            <strong>{control.label}</strong>
            <select
              value={String(control.value)}
              disabled={!configurable || !control.mutable || Boolean(update.running)}
              onChange={(event) =>
                void update.run(() => onUpdate({
                  taskId,
                  sessionId: session.id,
                  runtimeId,
                  controlId: control.id,
                  value:
                    control.kind === 'BOOLEAN'
                      ? event.target.value === 'true'
                      : event.target.value,
                  revision: controls.revision
                }))
              }
            >
              {control.kind === 'BOOLEAN' ? (
                <>
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </>
              ) : (
                control.choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))
              )}
            </select>
          </label>
        ))}
      </div>
      {update.state().pending ? <p className="muted">Updating provider session…</p> : null}
      {update.error ? <p className="provider-warning">{update.error.message}</p> : null}
    </div>
  );
}

function UsageMetric({ label, value }: { label: string; value?: number }) {
  return (
    <span className="usage-metric">
      <strong>{value === undefined ? '—' : value.toLocaleString()}</strong>
      <small>{label}</small>
    </span>
  );
}

function latestForSession<T extends { sessionId: string; observedAt: string }>(
  records: T[],
  sessionId?: string
): T | undefined {
  return records
    .filter((record) => record.sessionId === sessionId)
    .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
}

function formatArgv(argv?: string[]): string {
  return argv && argv.length > 0 ? argv.join(' ') : '—';
}

function formatList(values?: string[]): string {
  return values && values.length > 0 ? values.join(', ') : '—';
}

function formatSetting(value: unknown): string {
  if (value === undefined) {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'enabled' : 'disabled';
  }
  if (value !== null && typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}
