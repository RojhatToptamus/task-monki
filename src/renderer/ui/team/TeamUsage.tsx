import type { TeamUsage as RunnerUsage, TeamUsageRow } from '../../../shared/connections';
import type { TeamView } from '../../../shared/teamAdmin';
import { personName } from '../../model/formatting';
import type { HubSession } from './useHubSession';
import { useRunnerAdminReads } from './useTeamSetup';
import { Card } from '../../parts/Card';
import { Section } from '../../parts/Section';
import { Table } from '../../parts/Table';
import { Text } from '../../parts/Text';

const COUNT = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const MONTH = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' });
const DOLLARS = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const WHOLE_DOLLARS = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/**
 * What the team's own AI accounts paid for this month, by person, for its owners and admins:
 * each call on the team's key, or the runner's own account, as the runners' gateways counted it,
 * summed over the team's online runners. A person's own plan or key is theirs and is not here. Work
 * of no one's turn, such as a Design's, is the team's. Nothing shows before the first call. Spent is
 * an estimate at list prices, beside the member's monthly limit where one is set.
 */
export function TeamUsage({ team, session }: { team: TeamView; session: HubSession }) {
  const read = useRunnerAdminReads(session, team, () => true, (ops) => ops.readTeamUsage());
  const usage = read ? Object.values(read) : [];
  const month = usage[0]?.month;
  const rows = sum(usage.filter((entry) => entry.month === month));
  if (!month || rows.length === 0) return null;
  const memberOf = (personId: string | null) => (personId === null ? undefined : team.members.find((member) => member.personId === personId));
  const nameOf = (personId: string | null) => personId === null ? 'The team' : personName(memberOf(personId)?.name ?? 'Former member');
  const spent = (row: TeamUsageRow) => {
    const limit = memberOf(row.personId)?.monthlyLimitUsd;
    const amount = DOLLARS.format(row.costMicroUsd / 1_000_000);
    return typeof limit === 'number' ? `${amount} of ${WHOLE_DOLLARS.format(limit)}` : amount;
  };
  return (
    <Section title={`Usage in ${MONTH.format(new Date(`${month}-01T00:00:00.000Z`))}`}>
      <Card>
        <Table label="Usage" columns={['Person', ...['Requests', 'Input tokens', 'Output tokens', 'Spent'].map((label) => ({ label, kind: 'number' as const }))]}
          rows={rows.map((row) => ({
            key: row.personId ?? '',
            cells: [nameOf(row.personId), COUNT.format(row.requests), <Text key="input" tone="quiet" title={`${row.cachedInputTokens} from the provider's cache`}>{COUNT.format(row.inputTokens)}</Text>, COUNT.format(row.outputTokens), spent(row)]
          }))} />
      </Card>
      <Text block role="note">Estimated from list prices. Your provider's bill is the record, and its spend limit caps the team.</Text>
    </Section>
  );
}

/** One row per person over every runner, the most spent first. */
function sum(usage: readonly RunnerUsage[]): TeamUsageRow[] {
  const people = new Map<string | null, TeamUsageRow>();
  for (const row of usage.flatMap((entry) => entry.people)) {
    const kept = people.get(row.personId);
    people.set(row.personId, kept ? {
      personId: row.personId, requests: kept.requests + row.requests, inputTokens: kept.inputTokens + row.inputTokens,
      cachedInputTokens: kept.cachedInputTokens + row.cachedInputTokens, outputTokens: kept.outputTokens + row.outputTokens,
      costMicroUsd: kept.costMicroUsd + row.costMicroUsd
    } : { ...row });
  }
  return [...people.values()].sort((a, b) => b.costMicroUsd - a.costMicroUsd || b.outputTokens - a.outputTokens);
}
