import { useMemo } from 'react';
import type {
  AgentItemRecord,
  AgentSessionRecord,
  AgentSubagentObservationRecord,
  InteractionRequestRecord,
  RunRecord
} from '../../shared/contracts';
import { buildRunActivityProjection } from '../../shared/runActivity';
import { RawProviderMessage } from './RawProviderMessage';
import { humanizeEnum } from './display';
import { Notice } from '../parts/Notice';
import { OpenRow } from './OpenRow';
import { Disclosure } from '../parts/Disclosure';
import { Empty } from '../parts/Empty';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { State } from '../parts/State';
import { Text } from '../parts/Text';

interface SubagentHierarchyPanelProps {
  sessions: AgentSessionRecord[];
  runs: RunRecord[];
  items: AgentItemRecord[];
  interactions: InteractionRequestRecord[];
  observations: AgentSubagentObservationRecord[];
}

interface SubagentNodeData {
  session: AgentSessionRecord;
  children: SubagentNodeData[];
}

export function SubagentHierarchyPanel({
  sessions,
  runs,
  items,
  interactions,
  observations
}: SubagentHierarchyPanelProps) {
  const subagents = useMemo(
    () => sessions.filter((session) => session.role === 'SUBAGENT'),
    [sessions]
  );
  const forest = useMemo(() => buildSessionForest(subagents), [subagents]);
  const runsBySession = useMemo(
    () => groupBy(runs, (run) => run.sessionId),
    [runs]
  );
  const itemsByRun = useMemo(
    () => groupBy(items, (item) => item.runId),
    [items]
  );
  const interactionsBySession = useMemo(
    () => groupBy(interactions, (interaction) => interaction.sessionId),
    [interactions]
  );
  const observationsBySession = useMemo(
    () => groupBy(observations, (observation) => observation.sessionId),
    [observations]
  );

  if (subagents.length === 0) {
    return null;
  }

  const unresolvedCount = subagents.filter(
    (session) =>
      session.relationshipState === 'UNRESOLVED' ||
      session.relationshipState === 'CONTRADICTORY'
  ).length;

  const records = { runsBySession, itemsByRun, interactionsBySession, observationsBySession };
  return (
    <Group title="Subagent hierarchy" steps={<Text role="note">{subagents.length} {subagents.length === 1 ? 'child' : 'children'}</Text>}>
      <Notice tone="waiting">
        {unresolvedCount > 0 ? `${unresolvedCount} relationship${unresolvedCount === 1 ? ' needs' : 's need'} review because provider identifiers were missing or contradictory.` : null}
      </Notice>
      <List>{forest.map((node) => <SubagentNode key={node.session.id} node={node} records={records} />)}</List>
    </Group>
  );
}

interface SubagentRecords {
  runsBySession: Map<string, RunRecord[]>;
  itemsByRun: Map<string, AgentItemRecord[]>;
  interactionsBySession: Map<string, InteractionRequestRecord[]>;
  observationsBySession: Map<string, AgentSubagentObservationRecord[]>;
}

/** One child session: what it was asked, what it did, and the sessions it started itself. */
function SubagentNode({ node: { session, children }, records }: { node: SubagentNodeData; records: SubagentRecords }) {
  const runs = [...(records.runsBySession.get(session.id) ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const interactions = records.interactionsBySession.get(session.id) ?? [];
  const latest = [...(records.observationsBySession.get(session.id) ?? [])].sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
  const status = session.subagentStatus ?? session.status;
  return (
    <OpenRow begins={status === 'RUNNING' || status === 'PENDING_INIT'}
      name={session.providerNickname ?? session.providerRole ?? `Child ${shortId(session.providerSessionId ?? session.id)}`}
      note={<>{session.providerRole ?? '—'} <Text role="code">{session.providerSessionId ?? '—'}</Text></>}
      end={<>
        <State tone={session.relationshipState === 'RESOLVED' ? 'done' : 'waiting'}>{humanizeEnum(session.relationshipState)}</State>
        <State>{humanizeEnum(status)}</State>
      </>}>
      <Notice tone="waiting">{session.relationshipDetail}</Notice>
      <Facts wraps>
        <Fact label="Delegated prompt">{session.delegatedPrompt ?? '—'}</Fact>
        <Fact label="Requested model / effort">{session.requestedSettings.model ?? '—'} / {session.requestedSettings.reasoningEffort ?? '—'}</Fact>
        <Fact label="Parent thread"><Text role="code">{session.providerParentSessionId ?? session.parentSessionId ?? '—'}</Text></Fact>
        <Fact label="Agent path"><Text role="code">{session.agentPath ?? '—'}</Text></Fact>
      </Facts>
      {runs.length === 0 ? <Empty size="sm">No child turn activity has been correlated yet</Empty> : runs.map((run) => (
        <SubagentRunSummary key={run.id} run={run} items={records.itemsByRun.get(run.id) ?? []} interactions={interactions.filter((interaction) => interaction.runId === run.id)} />
      ))}
      {latest ? <>
        <Text role="note">Latest source: {humanizeEnum(latest.source)}</Text>
        <RawProviderMessage taskId={latest.taskId} reference={latest.rawMessage} />
      </> : null}
      {children.length > 0 ? <List label="Child sessions">{children.map((child) => <SubagentNode key={child.session.id} node={child} records={records} />)}</List> : null}
    </OpenRow>
  );
}

function SubagentRunSummary({ run, items, interactions }: { run: RunRecord; items: AgentItemRecord[]; interactions: InteractionRequestRecord[] }) {
  const rows = buildRunActivityProjection({ run, items, interactions }).rows.slice(-5);
  return (
    <Disclosure label={<><Text role="code">{run.providerTurnId ?? shortId(run.id)}</Text> {humanizeEnum(run.status)}</>} end={`${items.length} items, ${interactions.length} requests`}>
      {rows.length > 0 ? <List>{rows.map((row) => <Row key={row.key} name={row.label} note={[row.detail, row.metric].filter(Boolean).join(' ') || row.status} />)}</List>
        : <Empty size="sm">No curated activity rows for this turn</Empty>}
    </Disclosure>
  );
}

function buildSessionForest(sessions: AgentSessionRecord[]): SubagentNodeData[] {
  const nodes = new Map<string, SubagentNodeData>(
    sessions.map((session) => [session.id, { session, children: [] }])
  );
  const roots: SubagentNodeData[] = [];
  for (const node of nodes.values()) {
    const parent = node.session.parentSessionId
      ? nodes.get(node.session.parentSessionId)
      : undefined;
    if (parent && parent.session.id !== node.session.id) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const reachable = new Set<string>();
  const visit = (node: SubagentNodeData, lineage = new Set<string>()) => {
    if (lineage.has(node.session.id)) {
      return;
    }
    reachable.add(node.session.id);
    const nextLineage = new Set(lineage).add(node.session.id);
    node.children = node.children.filter(
      (child) => !nextLineage.has(child.session.id)
    );
    node.children.sort((a, b) => a.session.createdAt.localeCompare(b.session.createdAt));
    node.children.forEach((child) => visit(child, nextLineage));
  };
  roots.forEach((root) => visit(root));
  for (const node of nodes.values()) {
    if (!reachable.has(node.session.id)) {
      roots.push(node);
      visit(node);
    }
  }
  return roots.sort((a, b) => a.session.createdAt.localeCompare(b.session.createdAt));
}

function groupBy<T>(
  values: T[],
  key: (value: T) => string
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const value of values) {
    const groupKey = key(value);
    const group = grouped.get(groupKey);
    if (group) {
      group.push(value);
    } else {
      grouped.set(groupKey, [value]);
    }
  }
  return grouped;
}

function shortId(value: string): string {
  return value.slice(0, 8);
}
