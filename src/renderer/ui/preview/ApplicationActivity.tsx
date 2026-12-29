import type { AttemptSummary, PreviewStatus, ServiceStatus } from 'previewhost';
import { previewAddress, previewRunRows, type PreviewAddress } from '../../model/applicationPreviewRuns';
import { PreviewAddressActions } from './PreviewAddress';
import { clock, ServiceState } from './previewPresentation';
import { serviceTypeLabel } from '../../../shared/previewRun';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Empty } from '../../parts/Empty';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { Table } from '../../parts/Table';
import { Text } from '../../parts/Text';

const hasLogs = (service: Pick<ServiceStatus, 'type'>) => ['command', 'worker', 'job', 'compose'].includes(service.type);

/**
 * The record of what is running and what ran: the services of the current run, its setup steps,
 * data kept across stops, and the runs themselves. The table keeps one shape in every state so
 * nothing jumps when a run becomes ready.
 */
export function ApplicationActivity({ status, restoredRun, onLogs, onAsRun, onConfigureLogs, onOpenAddress, addresses = true }: {
  status?: PreviewStatus;
  /** Whether a service can have an address here; a runner's is not reached at one, so it has no column. */
  addresses?: boolean;
  /** Opens a serving address; without it addresses are text with their copy menu. */
  onOpenAddress?(address: PreviewAddress): void;
  restoredRun?: boolean;
  onLogs(attemptId: string, source?: string, failure?: boolean): void;
  /** Shows a run's configuration; without it, the configuration stays with the runner. */
  onAsRun?(attempt: AttemptSummary): void;
  onConfigureLogs?(services: string[]): void;
}) {
  const attempt = status?.candidate ?? status?.latest ?? status?.active;
  if (!attempt) return <Empty>No runs</Empty>;
  const entries = Object.entries(attempt.services ?? {});
  const services = entries.filter(([, service]) => service.type !== 'job');
  const external = entries.filter(([, service]) => service.type === 'attach' || service.type.startsWith('external-')).map(([id]) => id);
  const jobs = entries.filter(([, service]) => service.type === 'job');
  const serving = status?.active?.id === attempt.id;
  const retained = (name: string) => status?.data?.resources.some((resource) => resource.name === name);
  const unlisted = status?.data?.resources.filter((resource) => !entries.some(([id]) => id === resource.name)) ?? [];
  const runs = previewRunRows(status, !!restoredRun);
  // An environment whose services expired with the runtime has nothing to tabulate.
  const showTable = entries.length > 0 || attempt.type !== 'environment';
  const logsFor = (id: string | undefined, service: Pick<ServiceStatus, 'type' | 'state'>) =>
    hasLogs(service) ? (
      <Button label={`Logs for ${id ?? 'the application'}`} onPress={() => onLogs(attempt.id, id, service.state === 'failed')}>Logs</Button>
    ) : null;
  const since = `${serving ? 'Serving' : attempt === status?.candidate ? 'Starting' : 'Last run'} ${clock(attempt.startedAt)}`;
  return (
    <Stack gap="sections">
      {showTable ? (
        <Section title="Services" steps={since}>
          <Card>
            <Table
              label="Services"
              columns={['Service', 'Type', 'Status', ...(addresses ? [{ label: 'Address', kind: 'more' as const }] : []), { label: 'Actions', kind: 'steps' }]}
              rows={(services.length || jobs.length ? services : [['Application', { type: attempt.type, state: attempt.state } as ServiceStatus] as const]).map(([id, service]) => {
                const address = serving ? previewAddress(status, id === 'Application' ? undefined : id) : undefined;
                return { key: id, cells: [
                  id,
                  serviceTypeLabel(service.type),
                  <ServiceState service={service} />,
                  ...(addresses ? [address ? <PreviewAddressActions name={id} address={address} onOpen={onOpenAddress} /> : retained(id) ? 'Data kept' : null] : []),
                  logsFor(id === 'Application' ? undefined : id, service)
                ] };
              })}
            />
          </Card>
          {external.length ? (
            <Text role="note" block>
              {external.join(', ')} {external.length === 1 ? 'runs' : 'run'} outside this preview, so its logs are not here.
              {onConfigureLogs ? <> <Link onPress={() => onConfigureLogs(external)}>Ask agent to enable logs</Link></> : null}
            </Text>
          ) : null}
        </Section>
      ) : null}
      {jobs.length ? (
        <Section title="Setup steps">
          <Card>
            <Table label="Setup steps" columns={['Step', 'Status', { label: 'Actions', kind: 'steps' }]}
              rows={jobs.map(([id, service]) => ({ key: id, cells: [id, <ServiceState service={service} />, logsFor(id, service)] }))} />
          </Card>
        </Section>
      ) : null}
      {unlisted.length ? (
        <Section title="Kept data">
          <Card>
            <List>{unlisted.map((resource) => <Row key={resource.name} name={resource.name} end={serviceTypeLabel(resource.type)} />)}</List>
          </Card>
        </Section>
      ) : null}
      <Section title="Runs">
        <Card>
          <Table label="Runs" columns={['Result', 'Started', { label: 'Actions', kind: 'steps' }]}
            rows={runs.map((run) => ({
              key: run.attempt.id,
              // A run opens what it was started with; without that, it is only read.
              ...(onAsRun ? { label: `Run configuration at ${run.time}`, onOpen: () => onAsRun(run.attempt) } : {}),
              note: run.cause,
              cells: [
                run.outcome,
                run.time,
                run.logsAvailable ? <Button label={`Logs for the run at ${run.time}`} onPress={(event) => { event.stopPropagation(); onLogs(run.attempt.id, undefined, run.attempt.state === 'failed'); }}>Logs</Button> : null
              ]
            }))} />
        </Card>
      </Section>
    </Stack>
  );
}
