import { createRuntimeReadiness } from '../core/agent/AgentRuntimeReadiness';
import { acpCapabilities } from '../core/agent/acp/AcpRuntimeProfiles';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../core/agent/codex/codexCapabilities';
import type { AgentModel, AgentRuntimeCapabilities, AgentRuntimeDescriptor, AgentRuntimeState } from '../shared/contracts';
import { CLAUDE_WITH_EVERY_WAY } from './claudeProfile';
import { TEST_NOW } from './rendererRecords';

/** An agent as its host lists it: ready, or unable to start for `reason`. */
export function makeRuntimeState(runtime: AgentRuntimeDescriptor, capabilities: AgentRuntimeCapabilities, reason?: string): AgentRuntimeState {
  return {
    preflight: { runtime, capabilities, readiness: reason ? createRuntimeReadiness('AUTHENTICATION_REQUIRED', reason) : createRuntimeReadiness('READY', 'Ready.') },
    models: [],
    refreshedAt: TEST_NOW
  };
}

export const codexState = (reason?: string) => makeRuntimeState(CODEX_RUNTIME_DESCRIPTOR, codexCapabilities(), reason);
export const claudeState = (reason?: string) => makeRuntimeState(CLAUDE_WITH_EVERY_WAY.descriptor, acpCapabilities(CLAUDE_WITH_EVERY_WAY), reason);
export const CLAUDE_ID = CLAUDE_WITH_EVERY_WAY.descriptor.id;

export function makeModel(runtimeId: string, model: string, overrides: Partial<AgentModel> = {}): AgentModel {
  return {
    id: `${runtimeId}/${model}`, runtimeId, model, displayName: model, hidden: false, supportedReasoningEfforts: [], serviceTiers: [],
    inputModalities: ['text'], isDefault: false, ...overrides
  };
}
