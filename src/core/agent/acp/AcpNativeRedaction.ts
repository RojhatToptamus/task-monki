import type { AgentJsonValue } from '../../../shared/agent';
import {
  REDACTED_CREDENTIAL,
  isSensitiveCredentialFieldName,
  redactCredentialText,
  shouldRedactCredentialRecordEntry
} from '../AgentCredentialRedaction';
import {
  flattenSelectOptions,
  type AcpInitializeResponse,
  type AcpSessionConfigOption
} from './AcpProtocol';
import type { AcpNativeSessionState } from './AcpNativeSession';

const MAX_NATIVE_DEPTH = 8;
const MAX_NATIVE_COLLECTION = 500;
const MAX_NATIVE_STRING = 4_096;

/** Renderer/persistence-safe view; opaque data remains in the redacted 0600 journal. */
export function redactAcpNativeValue(
  value: unknown,
  sensitiveValues: readonly string[] = [],
  depth = 0
): AgentJsonValue {
  if (depth > MAX_NATIVE_DEPTH) return '[TRUNCATED]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'string') {
    return redactNativeString(value, sensitiveValues).slice(0, MAX_NATIVE_STRING);
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_NATIVE_COLLECTION)
      .map((entry) => redactAcpNativeValue(entry, sensitiveValues, depth + 1));
  }
  if (typeof value !== 'object' || value === undefined) return String(value);
  const record = value as Record<string, unknown>;
  const result: Record<string, AgentJsonValue> = {};
  for (const [key, nested] of Object.entries(record).slice(0, MAX_NATIVE_COLLECTION)) {
    // `_meta` is explicitly opaque in ACP. It belongs only in the protected
    // raw journal, never in settings, model catalogs, or renderer payloads.
    if (key === '_meta') continue;
    result[key] = shouldRedactCredentialRecordEntry(record, key, nested)
      ? REDACTED_CREDENTIAL
      : redactAcpNativeValue(nested, sensitiveValues, depth + 1);
  }
  return result;
}

export function sanitizeAcpNativeSession(
  state: AcpNativeSessionState,
  sensitiveValues: readonly string[] = []
): AcpNativeSessionState {
  if (!isSafeOperationalIdentifier(state.sessionId, sensitiveValues)) {
    throw new Error(
      'ACP native session view cannot publish a sensitive operational identifier.'
    );
  }
  const availableModes = (state.modes?.availableModes ?? []).filter((mode) =>
    isSafeOperationalIdentifier(mode.id, sensitiveValues)
  );
  return {
    sessionId: state.sessionId,
    modes: state.modes && availableModes.some((mode) => mode.id === state.modes?.currentModeId)
      ? {
          currentModeId: state.modes.currentModeId,
          availableModes: availableModes.map((mode) => ({
            id: mode.id,
            name: redactCredentialText(mode.name, sensitiveValues),
            description: mode.description
              ? redactCredentialText(mode.description, sensitiveValues)
              : null
          }))
        }
      : null,
    configOptions: state.configOptions
      .filter(
        (option) =>
          !isSensitiveConfig(option) &&
          isSafeOperationalIdentifier(option.id, sensitiveValues)
      )
      .flatMap((option) => projectConfigOption(option, sensitiveValues))
  };
}

/** The modes of an agent that reports none beside its config options, from its one `mode` option. */
function modesOfConfigOption(state: AcpNativeSessionState): Pick<AcpNativeSessionState, 'modes' | 'modeOptionId'> | undefined {
  if (state.modes && state.modeOptionId === undefined) return undefined;
  const options = state.configOptions.flatMap((option) => (option.type === 'select' && option.category === 'mode' ? [option] : []));
  const option = options.length === 1 ? options[0] : undefined;
  return option && {
    modes: {
      currentModeId: option.currentValue,
      availableModes: flattenSelectOptions(option).map((choice) => ({ id: choice.value, name: choice.name, description: choice.description ?? null }))
    },
    modeOptionId: option.id
  };
}

/** Exact operational identifiers/values, with opaque `_meta` removed. */
export function normalizeAcpOperationalSession(
  state: AcpNativeSessionState
): AcpNativeSessionState {
  const modes = state.modes
    ? {
        currentModeId: state.modes.currentModeId,
        availableModes: state.modes.availableModes.map((mode) => ({
          id: mode.id,
          name: mode.name,
          description: mode.description ?? null
        }))
      }
    : null;
  return {
    sessionId: state.sessionId,
    ...(modesOfConfigOption(state) ?? { modes }),
    configOptions: state.configOptions.map((option) =>
      option.type === 'boolean'
        ? {
            id: option.id,
            name: option.name,
            description: option.description ?? null,
            category: option.category ?? null,
            type: 'boolean',
            currentValue: option.currentValue
          }
        : {
            id: option.id,
            name: option.name,
            description: option.description ?? null,
            category: option.category ?? null,
            type: 'select',
            currentValue: option.currentValue,
            options: option.options.map((entry) =>
              'options' in entry
                ? {
                    group: entry.group,
                    name: entry.name,
                    options: entry.options.map((nested) => ({
                      value: nested.value,
                      name: nested.name,
                      description: nested.description ?? null
                    }))
                  }
                : {
                    value: entry.value,
                    name: entry.name,
                    description: entry.description ?? null
                  }
            )
          }
    )
  };
}

export function acpInitializeNativeView(
  initialize: AcpInitializeResponse | undefined,
  sensitiveValues: readonly string[] = []
): AgentJsonValue {
  if (!initialize) return null;
  const capabilities = initialize.agentCapabilities;
  return redactAcpNativeValue({
    protocolVersion: initialize.protocolVersion,
    agentInfo: initialize.agentInfo
      ? {
          name: initialize.agentInfo.name,
          title: initialize.agentInfo.title,
          version: initialize.agentInfo.version
        }
      : null,
    agentCapabilities: {
      loadSession: capabilities.loadSession === true,
      promptCapabilities: {
        image: capabilities.promptCapabilities?.image === true,
        audio: capabilities.promptCapabilities?.audio === true,
        embeddedContext: capabilities.promptCapabilities?.embeddedContext === true
      },
      mcpCapabilities: {
        http: capabilities.mcpCapabilities?.http === true,
        sse: capabilities.mcpCapabilities?.sse === true
      },
      sessionCapabilities: {
        list: Boolean(capabilities.sessionCapabilities?.list),
        delete: Boolean(capabilities.sessionCapabilities?.delete),
        additionalDirectories: Boolean(
          capabilities.sessionCapabilities?.additionalDirectories
        ),
        resume: Boolean(capabilities.sessionCapabilities?.resume),
        close: Boolean(capabilities.sessionCapabilities?.close),
        fork: Boolean(capabilities.sessionCapabilities?.fork)
      },
      quota: typeof capabilities.quota === 'object' && capabilities.quota !== null
    },
    // Announced outside the standard's own fields: a message can reach the running turn.
    steering: announcesSteering(initialize),
    authMethods: initialize.authMethods.map(schemaSelectedAuthMethod)
  }, sensitiveValues);
}

/** An agent that takes a message during a turn says so in its `_meta`, of which nothing else is kept. */
function announcesSteering(initialize: AcpInitializeResponse): boolean {
  const steering = initialize._meta?.steering;
  return typeof steering === 'object' && steering !== null && (steering as Record<string, unknown>).supported === true;
}

export function sanitizeAcpInitializeResponse(
  initialize: AcpInitializeResponse,
  sensitiveValues: readonly string[] = []
): AcpInitializeResponse {
  const view = acpInitializeNativeView(initialize, sensitiveValues) as {
    protocolVersion: number;
    agentInfo: AcpInitializeResponse['agentInfo'];
    agentCapabilities: {
      loadSession: boolean;
      promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean };
      mcpCapabilities: { http: boolean; sse: boolean };
      sessionCapabilities: Record<string, boolean>;
      quota: boolean;
    };
    steering: boolean;
    authMethods: unknown[];
  };
  const sessions = view.agentCapabilities.sessionCapabilities;
  return {
    protocolVersion: view.protocolVersion,
    agentInfo: view.agentInfo,
    authMethods: view.authMethods,
    agentCapabilities: {
      ...(view.agentCapabilities.quota ? { quota: {} } : {}),
      loadSession: view.agentCapabilities.loadSession,
      promptCapabilities: view.agentCapabilities.promptCapabilities,
      mcpCapabilities: view.agentCapabilities.mcpCapabilities,
      sessionCapabilities: {
        ...(sessions.list ? { list: {} } : {}),
        ...(sessions.delete ? { delete: {} } : {}),
        ...(sessions.additionalDirectories ? { additionalDirectories: {} } : {}),
        ...(sessions.resume ? { resume: {} } : {}),
        ...(sessions.close ? { close: {} } : {}),
        ...(sessions.fork ? { fork: {} } : {})
      },
      auth: {}
    },
    ...(view.steering ? { _meta: { steering: { supported: true } } } : {})
  };
}

export function redactNativeString(
  value: string,
  sensitiveValues: readonly string[] = []
): string {
  return redactCredentialText(value, sensitiveValues);
}

function projectConfigOption(
  option: AcpSessionConfigOption,
  sensitiveValues: readonly string[] = []
): AcpSessionConfigOption[] {
  const common = {
    id: option.id,
    name: redactCredentialText(option.name, sensitiveValues),
    description: option.description
      ? redactCredentialText(option.description, sensitiveValues)
      : null,
    category: option.category
      ? redactCredentialText(option.category, sensitiveValues)
      : null
  };
  if (option.type === 'boolean') {
    return [{
      ...common,
      type: 'boolean',
      currentValue: option.currentValue
    }];
  }
  const options: Extract<
    AcpSessionConfigOption,
    { type: 'select' }
  >['options'] = [];
  for (const entry of option.options) {
    if ('options' in entry) {
      options.push({
        group: redactCredentialText(entry.group, sensitiveValues),
        name: redactCredentialText(entry.name, sensitiveValues),
        options: entry.options
          .filter((nested) =>
            isSafeOperationalIdentifier(nested.value, sensitiveValues)
          )
          .map((nested) => ({
            value: nested.value,
            name: redactCredentialText(nested.name, sensitiveValues),
            description: nested.description
              ? redactCredentialText(nested.description, sensitiveValues)
              : null
          }))
      });
    } else if (isSafeOperationalIdentifier(entry.value, sensitiveValues)) {
      options.push({
        value: entry.value,
        name: redactCredentialText(entry.name, sensitiveValues),
        description: entry.description
          ? redactCredentialText(entry.description, sensitiveValues)
          : null
      });
    }
  }
  if (!flattenProjectedOptions(options).includes(option.currentValue)) return [];
  return [{
    ...common,
    type: 'select',
    currentValue: option.currentValue,
    options
  }];
}

function isSafeOperationalIdentifier(
  value: string,
  sensitiveValues: readonly string[]
): boolean {
  return redactCredentialText(value, sensitiveValues) === value;
}

function flattenProjectedOptions(
  options: Extract<AcpSessionConfigOption, { type: 'select' }>['options']
): string[] {
  return options.flatMap((entry) =>
    'options' in entry
      ? entry.options.map((option) => option.value)
      : [entry.value]
  );
}

function isSensitiveConfig(option: AcpSessionConfigOption): boolean {
  return [option.id, option.name, option.category ?? ''].some(
    isSensitiveCredentialFieldName
  );
}

function schemaSelectedAuthMethod(value: unknown): AgentJsonValue {
  if (!isRecord(value)) return {};
  return redactAcpNativeValue({
    id: stringValue(value.id),
    name: stringValue(value.name),
    description: stringValue(value.description)
  });
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
