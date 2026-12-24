import { roleReadiness, updateAgentWords } from '../../shared/agent';
import type {
  AgentRuntimeDiagnostic,
  AgentRuntimeReadinessStatus,
  AgentRuntimeState,
  TaskManagerAppSettings
} from '../../shared/contracts';
import {
  projectAgentExecutionSupport,
  type AgentExecutionOperation,
  type AgentExecutionSupportContext
} from '../../shared/agentExecutionSupport';
import { toolVersion, type SettingFact } from './toolFacts';

export type RuntimeReadinessTone = 'ok' | 'warning' | 'error' | 'muted';

export interface RuntimeReadinessView {
  canStart: boolean;
  label: string;
  detail: string;
  tone: RuntimeReadinessTone;
  optionSuffix: string;
  nextAction?: string;
  diagnostics: AgentRuntimeDiagnostic[];
  /** Concise, actionable diagnostics suitable for primary workflow surfaces. */
  warnings: AgentRuntimeDiagnostic[];
}

/** Why the agent `runtimeId` names is off, by `roleReadiness`; undefined while it is on or not here. */
export function agentOffReason(
  settings: Pick<TaskManagerAppSettings, 'disabledRuntimeIds'>,
  runtimes: readonly AgentRuntimeState[],
  runtimeId: string | undefined
): string | undefined {
  const agent = runtimes.find((runtime) => runtime.preflight.runtime.id === runtimeId)?.preflight.runtime;
  const readiness = agent ? roleReadiness(settings, agent) : undefined;
  return readiness && !readiness.ready ? readiness.reason : undefined;
}

export type ConfiguredRuntimeExecutionSelection =
  | { runtime: AgentRuntimeState; unavailableReason?: never }
  | { runtime?: never; unavailableReason: string };

/** Selects only the configured runtime. Workflow changes never cause provider fallback. */
export function selectConfiguredRuntimeForOperation(
  runtimes: AgentRuntimeState[],
  runtimeId: string | undefined,
  operation: AgentExecutionOperation,
  context: AgentExecutionSupportContext = {}
): ConfiguredRuntimeExecutionSelection {
  const runtime = runtimeId
    ? runtimes.find((candidate) => candidate.preflight.runtime.id === runtimeId)
    : undefined;
  if (!runtime) {
    return { unavailableReason: 'The configured agent connection is not available.' };
  }
  const unavailableReason = runtimeExecutionUnavailableReason(
    runtime,
    operation,
    context
  );
  return unavailableReason ? { unavailableReason } : { runtime };
}

export function runtimeExecutionUnavailableReason(
  runtime: AgentRuntimeState | undefined,
  operation: AgentExecutionOperation,
  context: AgentExecutionSupportContext = {}
): string | undefined {
  if (!runtime) return 'The configured agent connection is not available.';
  // Why it cannot start, in Task Monki's few words; the runtime's own sentence stays in a tooltip (DESIGN.md 5).
  if (!runtime.preflight.readiness.canStart) return runtimeFact(runtime).text;
  const support = projectAgentExecutionSupport(
    runtime.preflight.capabilities,
    operation,
    context
  );
  return support.supported ? undefined : support.reason;
}

/**
 * One renderer projection for runtime health. UI code consumes typed status;
 * it never infers availability by parsing provider error strings.
 */
export function runtimeReadinessView(
  runtime: AgentRuntimeState | undefined
): RuntimeReadinessView {
  if (!runtime) {
    return {
      canStart: false,
      label: 'Not checked',
      detail: 'Runtime status has not been loaded.',
      tone: 'muted',
      optionSuffix: ' (not checked)',
      diagnostics: [],
      warnings: []
    };
  }

  const { readiness } = runtime.preflight;
  const label = readiness.status === 'DISABLED' ? 'Unavailable' : readiness.summary;
  const tone: RuntimeReadinessTone =
    readiness.status === 'READY'
      ? 'ok'
      : readiness.status === 'DISCOVERED' || readiness.status === 'INITIALIZING'
        ? 'muted'
        : readiness.status === 'DEGRADED'
          ? 'warning'
          : 'error';
  return {
    canStart: readiness.canStart,
    label,
    detail: readiness.detail,
    tone,
    optionSuffix: readiness.status === 'READY'
      ? ''
      : ` (${label.toLocaleLowerCase()})`,
    nextAction: readiness.nextAction?.label,
    diagnostics: readiness.diagnostics,
    warnings: readiness.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'WARNING'
    )
  };
}

const BLOCKED_RUNTIME: Partial<Record<AgentRuntimeReadinessStatus, (name: string, version?: string) => string>> = {
  NOT_INSTALLED: (name) => `${name} was not found`,
  INCOMPATIBLE: (name, version) => (version ? `${name} ${version} is not supported` : `This ${name} is not supported`),
  AUTHENTICATION_REQUIRED: (name) => `${name} is signed out`,
  ACCOUNT_UNSUPPORTED: (name) => `${name}'s account is not supported`,
  FAILED: (name) => `${name} could not start`,
  UNSUPPORTED_SECURITY_POLICY: (name) => `${name}'s security policy is not supported`,
  DISABLED: (name) => `${name} is turned off`
};

/**
 * The agent a model runs on, said once under the model (DESIGN.md 5): its name and version while it
 * can start, otherwise why not, from its typed status and never the provider's own words, which
 * stay in the tooltip.
 */
export function runtimeFact(runtime: AgentRuntimeState | undefined): SettingFact {
  if (!runtime) return { text: 'Checking…', blocked: false };
  const { readiness, runtime: descriptor } = runtime.preflight;
  const name = descriptor.displayName;
  const version = toolVersion(runtime.preflight.runtimeVersion);
  if (readiness.canStart) return { text: version ? `${name} ${version}` : name, blocked: false };
  if (readiness.nextAction?.kind === 'UPDATE') return { text: updateAgentWords(descriptor), blocked: true };
  if (readiness.nextAction?.kind === 'DOWNLOAD') return { text: `${name} is not downloaded yet`, blocked: true };
  const words = BLOCKED_RUNTIME[readiness.status];
  if (!words) return { text: 'Checking…', blocked: false };
  return { text: words(name, version), blocked: true, ...(readiness.detail ? { title: readiness.detail } : {}) };
}
