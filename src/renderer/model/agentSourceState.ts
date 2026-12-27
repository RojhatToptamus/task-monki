import { RUNNER_CONNECTION_WORDS, type ConnectionSummary } from '../../shared/connections';
import type { ProgramDownload } from '../../shared/programs';
import { isTeamSource, loginPlace, sourceName, wayOf, type DeclaredAgent } from './connections';

/** An agent's state at the right of its row in Settings › Agents, in a few words and the tone it owes. */
export interface AgentSourceState {
  text: string;
  tone?: 'waiting' | 'blocked';
}

/**
 * What an agent runs on, as its row says it: the chosen source by a short name ("ChatGPT
 * Plus", "API key", "On this computer", "Team account"), the person's own on a runner as theirs ("Your Claude Max"), or
 * "Not connected", the same for every agent: the open row says which way it runs on. The team pays
 * under one name, whichever credential it is.
 */
export function agentSourceState(chosen: ConnectionSummary | undefined, agent: DeclaredAgent, download?: ProgramDownload): AgentSourceState {
  if (download?.percent !== undefined) return { text: `Downloading, ${download.percent}%` };
  if (!chosen) return { text: 'Not connected', tone: 'waiting' };
  // A source that waits for its agent alone: nothing to sign in to first.
  if (download && (chosen.state === 'connected' || chosen.kind === 'system')) return { text: 'Not downloaded', tone: 'waiting' };
  const team = isTeamSource(chosen);
  if (chosen.state === 'connected') {
    if (team) return { text: RUNNER_CONNECTION_WORDS.teamAccount };
    const plan = chosen.account?.plan;
    // The agent's name stands beside it.
    if (chosen.kind === 'system' && !plan) return { text: `On ${loginPlace(chosen)}` };
    const name = wayOf(agent, chosen) === 'KEY' ? 'API key' : plan ? `${agent.billing?.plan ?? agent.displayName} ${plan}` : sourceName(chosen, agent);
    return { text: chosen.place.kind === 'RUNNER' ? `Your ${name}` : name };
  }
  if (team) return { text: RUNNER_CONNECTION_WORDS.teamAccountDown, tone: 'blocked' };
  // A sign-in ends with the download it waited for, as the row's line says: its own end is read a moment later.
  if (chosen.state === 'connecting' && !download) return { text: 'Signing in…' };
  if (chosen.state === 'revoked' && !chosen.error) return { text: 'Signing out…' };
  return { text: 'Not connected', tone: 'waiting' };
}
