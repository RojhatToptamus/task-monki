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
import { humanizeEnum } from './display';
import { useAction } from '../parts/useAction';
import { Select } from '../parts/Select';
import { Notice } from '../parts/Notice';
import { Code } from '../parts/Code';
import { Disclosure } from '../parts/Disclosure';
import { Empty } from '../parts/Empty';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';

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

  const settingOf = (key: (typeof PROVIDER_SETTING_FIELDS)[number]['key']) =>
    observations.find((candidate) => candidate.settings[key] !== undefined)?.settings[key] ?? run?.observedSettings?.[key] ?? run?.requestedSettings[key];
  const diagnostics = runtimeState?.preflight.readiness.diagnostics ?? [];
  const id = (value: string | undefined) => <Text role="code">{value ?? '—'}</Text>;
  return (
    <Group title={`Reported by ${runtime?.displayName ?? server?.runtimeId ?? task.runtimeId}`}>
      <Stack>
        <Section title="Runtime">
          <Facts wraps>
            <Fact label="Status">{humanizeEnum(server?.status ?? (runtimeState ? runtimeState.preflight.readiness.status : 'UNKNOWN'))}</Fact>
            <Fact label="Integration" note={runtime ? `${humanizeEnum(runtime.kind)}, ${humanizeEnum(runtime.transport)}` : undefined}>{runtime?.displayName ?? server?.runtimeId ?? task.runtimeId}</Fact>
            <Fact label="Account">{runtimeState?.preflight.accountLabel ?? '—'}</Fact>
            <Fact label="Version">{id(runtimeState?.preflight.runtimeVersion)}</Fact>
            <Fact label="Executable">{id(server?.executable)}</Fact>
            <Fact label="Argv">{id(server?.argv.join(' '))}</Fact>
            <Fact label="Schema" note={server?.schemaHash ? id(server.schemaHash) : undefined}>{id(server?.schemaVersion)}</Fact>
            <Fact label="Session">{id(session?.providerSessionId)}</Fact>
            <Fact label="Raw journal">{id(server?.protocolJournalPath)}</Fact>
            {runtimeResolution ? <Fact label="Runtime probes" note={`${rejectedRuntimeProbes.length} rejected`}>{runtimeResolution.probes.length}</Fact> : null}
          </Facts>
          {diagnostics.length ? (
            <Disclosure label="Runtime diagnostics">
              <Stack>
                {diagnostics.map((diagnostic) => (
                  <Facts wraps key={`${diagnostic.code}:${diagnostic.message}:${diagnostic.detail ?? ''}`}>
                    <Fact label="Code">{id(diagnostic.code)}</Fact>
                    <Fact label="Stage">{humanizeEnum(diagnostic.stage)}</Fact>
                    <Fact label="Severity">{humanizeEnum(diagnostic.severity)}</Fact>
                    <Fact label="Message" note={diagnostic.detail}>{diagnostic.message}</Fact>
                  </Facts>
                ))}
              </Stack>
            </Disclosure>
          ) : null}
          {runtimeResolution ? (
            <Disclosure label="Runtime resolution probes">
              <Stack>
                <Facts wraps>
                  <Fact label="Selected" note={runtimeResolution.selectedVersion ?? 'version unknown'}>{id(runtimeResolution.selectedExecutable)}</Fact>
                  <Fact label="Source">{humanizeEnum(runtimeResolution.selectedSource)}</Fact>
                  <Fact label="Launch">{id(formatArgv(runtimeResolution.selectedLaunchArgv))}</Fact>
                  <Fact label="Required capabilities">{id(runtimeResolution.requiredCapabilities.join(', '))}</Fact>
                </Facts>
                {runtimeResolution.probes.map((probe, index) => (
                  <Facts wraps key={`${probe.source}:${probe.executable}:${index}`}>
                    <Fact label="Candidate" note={probe.version ?? 'version unknown'}>{id(probe.executable)}</Fact>
                    <Fact label="Status" note={humanizeEnum(probe.source)}>{probe.compatible ? 'Compatible' : 'Rejected'}</Fact>
                    <Fact label="Launch" note={probe.launchForm ? humanizeEnum(probe.launchForm) : undefined}>{id(formatArgv(probe.launchArgv))}</Fact>
                    <Fact label="Missing">{id(formatList(probe.missingCapabilities))}</Fact>
                    <Fact label="Detail">{probe.detail}</Fact>
                  </Facts>
                ))}
              </Stack>
            </Disclosure>
          ) : null}
        </Section>

        <Section title="Current settings">
          <Facts wraps>{PROVIDER_SETTING_FIELDS.map(({ key, label }) => <Fact key={key} label={label}>{formatSetting(settingOf(key))}</Fact>)}</Facts>
          {nativeSessionControls && session && runtime && onUpdateNativeSession && !held ? (
            <NativeSessionControlsPanel
              taskId={task.id}
              session={session}
              runtimeId={runtime.id}
              controls={nativeSessionControls}
              onUpdate={onUpdateNativeSession}
            />
          ) : null}
          {runtimeState?.native !== undefined ? <Disclosure label="Runtime-native metadata"><Code>{JSON.stringify(runtimeState.native, null, 2)}</Code></Disclosure> : null}
        </Section>

        <Section title="Token usage">
          {usage ? <>
            <Facts>
              <Fact label="Total">{formatCount(usage.total.totalTokens)}</Fact>
              <Fact label="Input">{formatCount(usage.total.inputTokens)}</Fact>
              <Fact label="Cached input">{formatCount(usage.total.cachedInputTokens)}</Fact>
              <Fact label="Output">{formatCount(usage.total.outputTokens)}</Fact>
              <Fact label="Reasoning output">{formatCount(usage.total.reasoningOutputTokens)}</Fact>
              <Fact label="Context window">{formatCount(usage.modelContextWindow)}</Fact>
            </Facts>
            <RawProviderMessage taskId={task.id} reference={usage.rawMessage} />
          </> : <Empty size="sm">No provider usage notification observed</Empty>}
        </Section>
      </Stack>
    </Group>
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
  if (controls.controls.length === 0) return null;
  return (
    <Section title="Native session controls" steps={configurable ? undefined : <Text role="note">Available while the session is idle</Text>}>
      <List>
        {controls.controls.map((control) => (
          <Row key={control.id} name={control.label} note={control.description}
            steps={<Select label={control.label} value={String(control.value)} disabled={!configurable || !control.mutable || Boolean(update.running)}
              options={control.kind === 'BOOLEAN' ? [{ value: 'true', label: 'Enabled' }, { value: 'false', label: 'Disabled' }] : control.choices.map(({ value, label }) => ({ value, label }))}
              onChange={(value) => void update.run(() => onUpdate({
                taskId, sessionId: session.id, runtimeId, controlId: control.id, value: control.kind === 'BOOLEAN' ? value === 'true' : value, revision: controls.revision
              }))} />} />
        ))}
      </List>
      {update.state().pending ? <Text role="note" live>Updating provider session…</Text> : null}
      <Notice>{update.error?.message}</Notice>
    </Section>
  );
}

const formatCount = (value: number | undefined) => (value === undefined ? '—' : value.toLocaleString());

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
