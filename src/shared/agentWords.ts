import { AGENT_NAMES, isAgentId, type AgentRuntimeId } from './agent';

/** Whose agent it is: a limit and a sign-in belong to it. */
export function agentOf(agent: AgentRuntimeId): string {
  return isAgentId(agent) ? AGENT_NAMES[agent] : 'the agent';
}

/** Who works on something, in one word: the family of the model where one agent has several that people know, or else the agent. */
export function whoWorks({ agent, model }: { agent: AgentRuntimeId; model?: string }): string {
  const family = /\b(opus|sonnet|haiku|fable)\b/iu.exec(model ?? '')?.[1]?.toLowerCase();
  return family ? family.charAt(0).toUpperCase() + family.slice(1) : agentOf(agent);
}
