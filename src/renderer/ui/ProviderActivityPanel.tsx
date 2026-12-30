import { useMemo } from 'react';
import type {
  AgentItemRecord,
  AgentPlanRevisionRecord,
  AgentProtocolMessageReference,
  AgentSessionRecord,
  AttachmentSubmissionRecord,
  DomainEvent,
  InteractionRequestRecord,
  RunRecord
} from '../../shared/contracts';
import {
  buildRunActivityProjection,
  compactActivitySummary,
  type RunActivityRow
} from '../../shared/runActivity';
import { RawProviderMessage } from './RawProviderMessage';
import { PlanList } from './Plan';
import { StructuredData, humanizeEnum } from './display';
import { OpenRow } from './OpenRow';
import { Code } from '../parts/Code';
import { Disclosure } from '../parts/Disclosure';
import { Empty } from '../parts/Empty';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { List } from '../parts/List';
import { Notice } from '../parts/Notice';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { State } from '../parts/State';
import { Text, type TextTone } from '../parts/Text';
import { pluralize } from '../model/formatting';

interface ProviderActivityPanelProps {
  runs: RunRecord[];
  sessions: AgentSessionRecord[];
  items: AgentItemRecord[];
  planRevisions: AgentPlanRevisionRecord[];
  interactions: InteractionRequestRecord[];
  events: DomainEvent[];
}

interface ProviderRunNode {
  run: RunRecord;
  children: ProviderRunNode[];
}

export function ProviderActivityPanel({
  runs,
  sessions,
  items,
  planRevisions,
  interactions,
  events
}: ProviderActivityPanelProps) {
  const runForest = useMemo(() => buildRunForest(runs), [runs]);
  const sessionById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions]
  );
  const itemsByRun = useMemo(() => groupBy(items, (item) => item.runId), [items]);
  const plansByRun = useMemo(
    () => groupBy(planRevisions, (plan) => plan.runId),
    [planRevisions]
  );
  const interactionsByRun = useMemo(
    () => groupBy(interactions, (interaction) => interaction.runId),
    [interactions]
  );
  const eventsByRun = useMemo(
    () =>
      groupBy(
        events.filter(
          (event) =>
            event.runId &&
            event.type === 'AGENT_ACTIVITY_RECEIVED' &&
            isRichProviderEvent(asObject(event.payload).eventType)
        ),
        (event) => event.runId ?? ''
      ),
    [events]
  );
  const hasLiveRun = runs.some((run) =>
    ['STARTING', 'RUNNING', 'QUEUED', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)
  );

  if (runs.length === 0) {
    return null;
  }

  const records = { sessionById, itemsByRun, plansByRun, interactionsByRun, eventsByRun };
  return (
    <Group title="Provider activity">
      <Disclosure open={hasLiveRun} label={pluralize(runs.length, 'turn')}>
        <List>{runForest.map((node, index) => <ProviderRun key={node.run.id} node={node} begins={index === 0} records={records} />)}</List>
      </Disclosure>
    </Group>
  );
}

interface ProviderRecords {
  sessionById: Map<string, AgentSessionRecord>;
  itemsByRun: Map<string, AgentItemRecord[]>;
  plansByRun: Map<string, AgentPlanRevisionRecord[]>;
  interactionsByRun: Map<string, InteractionRequestRecord[]>;
  eventsByRun: Map<string, DomainEvent[]>;
}

const RUN_INKS: Partial<Record<RunRecord['status'], TextTone>> = { COMPLETED: 'done', FAILED: 'failed', LOST: 'failed', RUNNING: 'info' };

/** One turn: what the provider reported of it, and the turns that it started itself. */
function ProviderRun({ node: { run, children }, begins, records }: { node: ProviderRunNode; begins: boolean; records: ProviderRecords }) {
  const session = records.sessionById.get(run.sessionId);
  const items = [...(records.itemsByRun.get(run.id) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const plans = [...(records.plansByRun.get(run.id) ?? [])].sort((a, b) => a.revision - b.revision);
  const interactions = [...(records.interactionsByRun.get(run.id) ?? [])].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  const events = records.eventsByRun.get(run.id) ?? [];
  const child = session?.role === 'SUBAGENT' ? session : undefined;
  return (
    <OpenRow begins={begins || ['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)} name={`${humanizeEnum(run.mode)} turn`}
      note={<>{child ? `${child.providerNickname ?? child.providerRole ?? 'Subagent'}, ` : null}{new Date(run.startedAt).toLocaleString()} <Text role="code">{run.providerTurnId ?? '—'}</Text></>}
      end={<State tone={RUN_INKS[run.status]}>{humanizeEnum(run.status)}</State>}>
      <Facts wraps>
        {child ? <>
          <Fact label="Child thread"><Text role="code">{child.providerSessionId ?? child.id}</Text></Fact>
          <Fact label="Role">{child.providerRole ?? 'role unreported'}</Fact>
          <Fact label="Parent"><Text role="code">{child.providerParentSessionId ?? child.parentSessionId ?? 'unresolved'}</Text></Fact>
        </> : null}
        <Fact label="Status source">{run.providerTerminalSource ? humanizeEnum(run.providerTerminalSource) : run.origin === 'PROVIDER_SUBAGENT' ? 'Observed provider child lifecycle' : 'Task Monki lifecycle'}</Fact>
      </Facts>
      {run.providerTerminalRawMessage ? <RawProviderMessage taskId={run.taskId} reference={run.providerTerminalRawMessage} /> : null}
      {run.attachmentSubmissions?.length ? <AttachmentSubmissionDetails submissions={run.attachmentSubmissions} /> : null}
      {plans.length > 0 ? <PlanHistory plans={plans} /> : null}
      {buildRunActivityProjection({ run, items, interactions }).sections.map((section) => (
        <Section key={section.key} title={section.title} steps={<Text role="note">{pluralize(section.rows.length, 'row')}</Text>}>
          <List>{section.rows.map((row) => <ActivityRow key={row.key} row={row} />)}</List>
        </Section>
      ))}
      {items.length > 0 || events.length > 0 ? (
        <Disclosure label="Raw protocol" end={`${pluralize(items.length, 'item')}, ${pluralize(events.length, 'event')}`}>
          <Stack>
            {items.map((item) => <ProviderItem key={item.id} item={item} />)}
            {events.map((event) => <ProviderLifecycleEvent key={event.id} event={event} />)}
          </Stack>
        </Disclosure>
      ) : null}
      {items.length === 0 && plans.length === 0 && interactions.length === 0 ? <Empty size="sm">No materialized provider items for this turn</Empty> : null}
      {children.length > 0 ? <List label="Turns it started">{children.map((node) => <ProviderRun key={node.run.id} node={node} begins={false} records={records} />)}</List> : null}
    </OpenRow>
  );
}

function AttachmentSubmissionDetails({ submissions }: { submissions: AttachmentSubmissionRecord[] }) {
  return (
    <Disclosure label="Attachment submissions" end={`${pluralize(submissions.length, 'file')}, recorded after provider start`}>
      <Text role="note">Submission evidence does not prove that the model read or used a file.</Text>
      <List>
        {[...submissions].sort((left, right) => left.ordinal - right.ordinal).map((submission) => (
          <Row key={submission.attachmentId} name={`${submission.kind === 'image' ? 'Image' : 'Text'} attachment #${submission.ordinal + 1}`}
            note={<>{submission.mediaType}, {submission.byteCount.toLocaleString()} bytes, <Text role="code">sha256:{submission.sha256.slice(0, 12)}…</Text>, {humanizeEnum(submission.correlation.kind)} <Text role="code">{submission.correlation.id}</Text></>}
            end={<><Text role="note">{humanizeEnum(submission.transport)}</Text><Text role="note">{new Date(submission.submittedAt).toLocaleString()}</Text></>} />
        ))}
      </List>
    </Disclosure>
  );
}

function ActivityRow({ row }: { row: RunActivityRow }) {
  return (
    <Row name={row.label} note={[row.detail, row.metric].filter(Boolean).join(', ') || 'No detail reported'}
      end={<State tone={row.status === 'active' ? 'info' : row.status === 'failed' ? 'failed' : 'quiet'}>{humanizeEnum(row.status)}</State>}>
      {row.grouped && row.children?.length ? (
        <Disclosure label={pluralize(row.children.length, 'detail')}>
          <List>{row.children.map((child) => <Row key={child.key} name={compactActivitySummary(child)} end={new Date(child.at).toLocaleTimeString()} />)}</List>
        </Disclosure>
      ) : null}
    </Row>
  );
}

function ProviderLifecycleEvent({ event }: { event: DomainEvent }) {
  const payload = asObject(event.payload);
  const eventType = stringValue(payload.eventType) ?? 'provider/event';
  return (
    <Section title={providerEventTitle(eventType)} steps={<Text role="note">{new Date(event.receivedAt).toLocaleTimeString()}</Text>}>
      {eventType === 'error' ? <StructuredData value={payload.error ?? {}} /> : <Text block tone="quiet">{
        eventType === 'model/rerouted' ? `${stringValue(payload.fromModel) ?? 'unknown'} → ${stringValue(payload.model) ?? 'unknown'}${payload.reason ? `, ${String(payload.reason)}` : ''}`
          : eventType === 'turn/diff/updated' ? `Provider aggregate diff updated (${Number(payload.byteCount ?? 0).toLocaleString()} bytes).`
            : eventType === 'thread/compacted' ? 'The agent runtime reported automatic context compaction.'
              : stringValue(payload.message) ?? eventType
      }</Text>}
      <RawProviderMessage taskId={event.taskId} reference={asProtocolReference(payload.provenance)} />
    </Section>
  );
}

function PlanHistory({ plans }: { plans: AgentPlanRevisionRecord[] }) {
  const latest = plans.at(-1);
  if (!latest) return null;
  return (
    <Section title="Plan history" steps={<Text role="note">Revision {latest.revision} of {plans.length}</Text>}>
      {latest.explanation ? <Text block tone="quiet">{latest.explanation}</Text> : null}
      <PlanList steps={latest.steps} />
      {plans.length > 1 ? (
        <Disclosure label={`${plans.length - 1} earlier revisions`}>
          <List>{plans.slice(0, -1).reverse().map((plan) => <Row key={plan.id} name={`Revision ${plan.revision}`} note={plan.steps.map((step) => step.step).join(' → ')} />)}</List>
        </Disclosure>
      ) : null}
      <RawProviderMessage taskId={latest.taskId} reference={latest.rawMessage} />
    </Section>
  );
}

function ProviderItem({ item }: { item: AgentItemRecord }) {
  const payload = asObject(item.payload);
  return (
    <Section title={itemTitle(item.type, payload)} steps={<Text role="note">{humanizeEnum(item.status)}, {humanizeEnum(item.type)}</Text>}>
      <ItemBody type={item.type} payload={payload} />
      <RawProviderMessage taskId={item.taskId} reference={item.rawMessage} />
    </Section>
  );
}

const Said = ({ children }: { children: string }) => <Text block tone="quiet">{children}</Text>;

function ItemBody({ type, payload }: { type: AgentItemRecord['type']; payload: Record<string, unknown> }) {
  const text = (key: string) => stringValue(payload[key]);
  switch (type) {
    case 'USER_MESSAGE': return <Said>{extractUserText(payload) || 'User input'}</Said>;
    case 'AGENT_MESSAGE': return <Said>{text('text') || 'No text'}</Said>;
    case 'REVIEW': return <Said>{text('review') || 'Review mode event'}</Said>;
    case 'PLAN': return <Said>{text('text') || 'Plan item'}</Said>;
    case 'CONTEXT_COMPACTION': return <Said>The agent runtime reported conversation context compaction.</Said>;
    case 'REASONING_SUMMARY': {
      const summaries = stringArray(payload.summary);
      return <>
        <Notice tone="waiting">A summary of its reasoning from the provider, not the reasoning itself.</Notice>
        {summaries.length > 0 ? summaries.map((summary, index) => <Said key={index}>{summary}</Said>) : <Empty size="sm">No readable summary was included</Empty>}
      </>;
    }
    case 'COMMAND_EXECUTION': return <>
      <Facts wraps>
        <Fact label="Command"><Text role="code">{text('command') || 'unknown'}</Text></Fact>
        <Fact label="Working directory"><Text role="code">{text('cwd') || 'unknown'}</Text></Fact>
        <Fact label="Exit / duration">{formatNullable(payload.exitCode)} / {formatDuration(payload.durationMs)}</Fact>
        {Array.isArray(payload.commandActions) && payload.commandActions.length > 0 ? <Fact label="Parsed actions"><StructuredData value={payload.commandActions} /></Fact> : null}
      </Facts>
      {text('aggregatedOutput') ? <Disclosure label="Command output, as the provider reports it"><Code>{text('aggregatedOutput')}</Code></Disclosure> : null}
    </>;
    case 'FILE_CHANGE': return <>{(Array.isArray(payload.changes) ? payload.changes : []).map((change, index) => {
      const value = asObject(change);
      return (
        <Disclosure key={`${stringValue(value.path)}:${index}`} label={<>{stringValue(value.kind) || 'change'} <Text role="code">{stringValue(value.path) || 'unknown'}</Text></>}>
          <Code>{stringValue(value.diff) || 'No provider diff.'}</Code>
        </Disclosure>
      );
    })}</>;
    case 'MCP_TOOL_CALL':
    case 'DYNAMIC_TOOL_CALL': {
      const result = payload.result || payload.contentItems || payload.error;
      return (
        <Facts wraps>
          <Fact label="Tool"><Text role="code">{[text('server'), text('namespace'), text('tool')].filter(Boolean).join(' / ')}</Text></Fact>
          <Fact label="Arguments"><StructuredData value={payload.arguments ?? {}} /></Fact>
          {result ? <Fact label="Result"><StructuredData value={payload.result ?? payload.contentItems ?? payload.error} /></Fact> : null}
        </Facts>
      );
    }
    case 'WEB_SEARCH': return (
      <Facts wraps>
        <Fact label="Query">{text('query') || 'unknown'}</Fact>
        {payload.action ? <Fact label="Action"><StructuredData value={payload.action} /></Fact> : null}
      </Facts>
    );
    case 'SUBAGENT': return text('type') === 'collabAgentToolCall' ? (
      <Facts wraps>
        <Fact label="Collaboration tool">{humanizeEnum(text('tool') ?? 'unknown')}</Fact>
        <Fact label="Sender thread"><Text role="code">{text('senderThreadId') ?? 'unknown'}</Text></Fact>
        <Fact label="Receiver threads"><Text role="code">{stringArray(payload.receiverThreadIds).join(', ') || 'none reported'}</Text></Fact>
        <Fact label="Delegated prompt">{text('prompt') ?? 'not supplied'}</Fact>
        <Fact label="Requested model / effort">{text('model') ?? 'inherited or unknown'} / {text('reasoningEffort') ?? 'inherited or unknown'}</Fact>
        <Fact label="Reported agent states"><StructuredData value={payload.agentsStates ?? {}} /></Fact>
      </Facts>
    ) : (
      <Facts wraps>
        <Fact label="Activity">{humanizeEnum(text('kind') ?? 'unknown')}</Fact>
        <Fact label="Child thread"><Text role="code">{text('agentThreadId') ?? 'unknown'}</Text></Fact>
        <Fact label="Agent path"><Text role="code">{text('agentPath') ?? 'not reported'}</Text></Fact>
      </Facts>
    );
    default: return <Empty size="sm">Provider item type: {text('type') || type}</Empty>;
  }
}

function itemTitle(
  type: AgentItemRecord['type'],
  payload: Record<string, unknown>
): string {
  if (type === 'COMMAND_EXECUTION') {
    return stringValue(payload.command) || 'Command';
  }
  if (type === 'MCP_TOOL_CALL' || type === 'DYNAMIC_TOOL_CALL') {
    return stringValue(payload.tool) || 'Tool call';
  }
  if (type === 'WEB_SEARCH') {
    return 'Web search';
  }
  if (type === 'REASONING_SUMMARY') {
    return 'Provider reasoning summary';
  }
  if (type === 'REVIEW') {
    return stringValue(payload.type) === 'enteredReviewMode'
      ? 'Review started'
      : 'Review completed';
  }
  if (type === 'SUBAGENT') {
    return stringValue(payload.tool)
      ? `Subagent ${humanizeEnum(stringValue(payload.tool) ?? '')}`
      : 'Subagent activity';
  }
  return humanizeEnum(type);
}

function buildRunForest(runs: RunRecord[]): ProviderRunNode[] {
  const nodes = new Map<string, ProviderRunNode>(
    runs.map((run) => [run.id, { run, children: [] }])
  );
  const roots: ProviderRunNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.run.parentRunId
      ? nodes.get(node.run.parentRunId)
      : undefined;
    if (parent && parent.run.id !== node.run.id) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const reachable = new Set<string>();
  const visit = (node: ProviderRunNode, lineage = new Set<string>()) => {
    if (lineage.has(node.run.id)) {
      return;
    }
    reachable.add(node.run.id);
    const nextLineage = new Set(lineage).add(node.run.id);
    node.children = node.children.filter((child) => !nextLineage.has(child.run.id));
    node.children.sort((a, b) => a.run.startedAt.localeCompare(b.run.startedAt));
    node.children.forEach((child) => visit(child, nextLineage));
  };
  roots.forEach((root) => visit(root));
  for (const node of nodes.values()) {
    if (!reachable.has(node.run.id)) {
      roots.push(node);
      visit(node);
    }
  }
  return roots.sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt));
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

function extractUserText(payload: Record<string, unknown>): string {
  if (!Array.isArray(payload.content)) {
    return '';
  }
  return payload.content
    .map((entry) => {
      const value = asObject(entry);
      return stringValue(value.text);
    })
    .filter((value): value is string => Boolean(value))
    .join('\n');
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function formatNullable(value: unknown): string {
  return typeof value === 'number' ? String(value) : '—';
}

function formatDuration(value: unknown): string {
  return typeof value === 'number' ? `${value} ms` : '—';
}

function isRichProviderEvent(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    [
      'error',
      'warning',
      'model/rerouted',
      'turn/diff/updated',
      'thread/compacted'
    ].includes(value)
  );
}

function providerEventTitle(eventType: string): string {
  switch (eventType) {
    case 'error':
      return 'Provider error';
    case 'warning':
      return 'Provider warning';
    case 'model/rerouted':
      return 'Model rerouted';
    case 'turn/diff/updated':
      return 'Provider aggregate diff';
    case 'thread/compacted':
      return 'Context compacted';
    default:
      return eventType;
  }
}

function asProtocolReference(
  value: unknown
): AgentProtocolMessageReference | undefined {
  const record = asObject(value);
  return typeof record.serverInstanceId === 'string' &&
    typeof record.sequence === 'number' &&
    record.direction === 'INBOUND' &&
    typeof record.recordedAt === 'string' &&
    typeof record.byteOffset === 'number' &&
    typeof record.byteLength === 'number' &&
    typeof record.sha256 === 'string'
    ? {
        serverInstanceId: record.serverInstanceId,
        sequence: record.sequence,
        direction: 'INBOUND',
        recordedAt: record.recordedAt,
        byteOffset: record.byteOffset,
        byteLength: record.byteLength,
        sha256: record.sha256
      }
    : undefined;
}
