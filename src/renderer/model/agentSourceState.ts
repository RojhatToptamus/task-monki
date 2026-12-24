import { RUNNER_CONNECTION_WORDS, type ConnectionSummary } from '../../shared/connections';
import type { ProgramDownload } from '../../shared/programs';
import { isTeamSource, sourceName, wayOf, type DeclaredAgent } from './connections';

/** An agent's state at the right of its row in Settings › Agents, in a few words and the tone it owes. */
export interface AgentSourceState {
  text: string;
  tone?: 'waiting' | 'blocked';
}

/**
 * What an agent runs on, as its row says it: the chosen source by a short name ("ChatGPT
 * Plus", "API key", "Team account"), the person's own on a runner as theirs ("Your Claude Max"), the
 * chosen source that does not run ("API key not connected"), or that nothing is chosen. The team pays under one name, whichever credential it is.
 */
export function agentSourceState(chosen: ConnectionSummary | undefined, agent: DeclaredAgent, download?: ProgramDownload): AgentSourceState {
  if (download?.percent !== undefined) return { text: `Downloading, ${download.percent}%` };
  if (!chosen) return { text: 'Not connected', tone: 'waiting' };
  if (download && chosen.state === 'connected') return { text: 'Not downloaded', tone: 'waiting' };
  const team = isTeamSource(chosen);
  if (chosen.state === 'connected') {
    if (team) return { text: RUNNER_CONNECTION_WORDS.teamAccount };
    const plan = chosen.account?.plan;
    const name = wayOf(agent, chosen) === 'KEY' ? 'API key' : plan ? `${agent.billing?.plan ?? agent.displayName} ${plan}` : sourceName(chosen, agent);
    return { text: chosen.place.kind === 'RUNNER' ? `Your ${name}` : name };
  }
  if (team) return { text: RUNNER_CONNECTION_WORDS.teamAccountDown, tone: 'blocked' };
  if (chosen.state === 'connecting') return { text: 'Signing in…' };
  if (chosen.state === 'revoked' && !chosen.error) return { text: 'Signing out…' };
  // Which source is chosen, and that it does not run: never a bare state beside another that does.
  return { text: `${sourceName(chosen, agent)} not connected`, tone: 'waiting' };
}
