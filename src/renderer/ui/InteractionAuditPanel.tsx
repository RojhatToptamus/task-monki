import type {
  AgentSessionRecord,
  InteractionRequestRecord
} from '../../shared/contracts';
import { RawProviderMessage } from './RawProviderMessage';
import { StructuredData, humanizeEnum } from './display';
import { OpenRow } from './OpenRow';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { List } from '../parts/List';
import { State } from '../parts/State';
import { Text } from '../parts/Text';

export function InteractionAuditPanel({
  interactions,
  sessions
}: {
  interactions: InteractionRequestRecord[];
  sessions: AgentSessionRecord[];
}) {
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const historical = interactions
    .filter((interaction) => !['PENDING', 'RESPONDING'].includes(interaction.status))
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));

  if (historical.length === 0) {
    return null;
  }

  return (
    <Group title="Interaction audit" steps={<Text role="note">{historical.length}</Text>}>
      <List>
        {historical.map((interaction) => (
          <OpenRow key={interaction.id} name={humanizeEnum(interaction.type)} end={<State>{humanizeEnum(interaction.status)}</State>}
            note={<>{new Date(interaction.requestedAt).toLocaleString()}, request <Text role="code">{String(interaction.providerRequestId)}</Text></>}>
            <Facts wraps>
              <Fact label="Run / turn"><Text role="code">{interaction.runId.slice(0, 8)} / {interaction.providerTurnId ?? '—'}</Text></Fact>
              <Fact label="Source thread"><SessionSource session={sessionById.get(interaction.sessionId)} fallbackId={interaction.sessionId} /></Fact>
              <Fact label="Decision">{interaction.decision ? <StructuredData value={interaction.decision} /> : 'No response was sent'}</Fact>
              <Fact label="Resolution">{interaction.resolution ? <StructuredData value={interaction.resolution} /> : humanizeEnum(interaction.status)}</Fact>
            </Facts>
            <RawProviderMessage taskId={interaction.taskId} reference={interaction.requestRawMessage} />
            {interaction.responseRawMessage ? <RawProviderMessage taskId={interaction.taskId} reference={interaction.responseRawMessage} /> : null}
          </OpenRow>
        ))}
      </List>
    </Group>
  );
}

/** Who sent the request, in words, then the id to copy. */
function SessionSource({ session, fallbackId }: { session: AgentSessionRecord | undefined; fallbackId: string }) {
  const label = session
    ? session.providerNickname ??
      session.providerRole ??
      (session.role === 'SUBAGENT' ? 'Subagent' : 'Primary agent')
    : 'Unknown local session';
  return <>{label} <Text role="code">{session ? session.providerSessionId ?? session.id : fallbackId.slice(0, 8)}</Text></>;
}
