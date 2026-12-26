import type {
  ConfigurationBindingsInspection,
  PreviewStatus,
  ServiceStatus
} from 'previewhost';
import { HostRequestError } from '../../api/hostTransports';
import { serviceOutcome } from '../../model/applicationPreviewRuns';
import { commandRejection } from '../../model/teamDriving';
import { useNotify } from '../NotifyContext';
import { failureMessage } from '../../model/failureMessage';
import { Fact, Facts } from '../../parts/Facts';
import { IconButton } from '../../parts/IconButton';
import { FactLine, Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { State } from '../../parts/State';
import { Text, type TextTone } from '../../parts/Text';

/** What failed, in the person's words: a runner's refusal of a step by that step, else the error's own. */
export const message = (error: unknown) =>
  error instanceof HostRequestError && error.status === undefined && error.op ? commandRejection(error.code, error.op) ?? error.message
    : failureMessage(error, 'The preview request failed.');
export const expected = (status?: PreviewStatus) => ({
  active: status?.active?.id ?? null,
  candidate: status?.candidate?.id ?? null,
  latest: status?.latest?.id ?? null
});
/** Run times use the system clock format without seconds. */
export const clock = (iso: string) => {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : '';
};
export const label = (state: string) =>
  state.replaceAll('-', ' ').replace(/^./, (value) => value.toUpperCase());

export function serviceTypeLabel(type: string): string {
  if (type === 'command') return 'Server';
  if (type === 'job') return 'Step';
  if (type === 'worker') return 'Worker';
  if (type === 'attach') return 'External HTTP';
  if (type === 'static') return 'Static files';
  if (type === 'postgres' || type === 'external-postgres') return 'PostgreSQL';
  if (type === 'redis' || type === 'external-redis') return 'Redis';
  if (type === 'external-tcp') return 'External TCP';
  if (type === 'compose') return 'Compose service';
  return label(type);
}

/** The home folder reads as `~`. */
export function homePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

/** The first segment and as many trailing segments as fit; the end of a path is what identifies it. */
export function middleTruncatePath(path: string, max = 48): string {
  if (path.length <= max) return path;
  const parts = path.split('/');
  const head = parts[0] === '' ? `/${parts[1] ?? ''}` : parts[0]!;
  const rest = parts.slice(parts[0] === '' ? 2 : 1);
  let tail = rest.at(-1) ?? '';
  for (let i = rest.length - 2; i >= 0; i -= 1) {
    const next = `${rest[i]}/${tail}`;
    if (head.length + 3 + next.length > max) break;
    tail = next;
  }
  return `${head}/…/${tail}`;
}

/** A long machine path on one line: home abbreviated, middle truncated. The full path stays in `title`. */
export function shortenPath(directory: string, max?: number): string {
  return middleTruncatePath(homePath(directory), max);
}

export function basename(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function parentPath(path: string): string {
  const index = path.replace(/\/+$/, '').lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : '/';
}

/** Where a command runs, named for the person: the task's own worktree or an external folder. */
export function folderName(directory: string, projectDirectory?: string): string {
  if (projectDirectory) {
    if (directory === projectDirectory) return 'worktree';
    if (directory.startsWith(`${projectDirectory}/`))
      return `worktree/${directory.slice(projectDirectory.length + 1)}`;
  }
  return directory.split('/').filter(Boolean).at(-1) ?? directory;
}

/** Copies the whole path of a folder that a row shows in short. */
export function CopyPath({ path }: { path: string }) {
  const notify = useNotify();
  return <IconButton copies={path} label="Copy path" onFail={() => notify('The path could not be copied.', 'error')} />;
}

const SERVICE_TONES: Partial<Record<ServiceStatus['state'], TextTone>> = { ready: 'done', succeeded: 'done', failed: 'failed', starting: 'info', waiting: 'info' };

/** One state word per service, and after it the fact that decided it. */
export function ServiceState({ service }: { service: Pick<ServiceStatus, 'type' | 'state' | 'waitingFor' | 'error'> }) {
  const { word, detail } = serviceOutcome(service);
  return <Line><State tone={SERVICE_TONES[service.state] ?? 'quiet'}>{word}</State>{detail ? <Text role="note">{detail}</Text> : null}</Line>;
}

/** The secrets that something reads: each by its name, with the variables that get it. */
export function secretUses(bindings: ReadonlyArray<{ key: string; service?: string }>): string {
  return bindings.map((binding) => (binding.service ? `${binding.key} in ${binding.service}` : binding.key)).join(', ');
}

type Description = ConfigurationBindingsInspection['description'];
type DescribedService = Description['spec'] extends infer Spec
  ? Spec extends { type: 'environment'; services: infer Services }
    ? Services[keyof Services]
    : never
  : never;

/** What runs and what it can reach, without the values of its variables: what a person approves. */
export function PreviewRunReview({ description, projectDirectory }: { description: Description; projectDirectory?: string }) {
  const spec = description.spec;
  const services: Array<[string, DescribedService | Description['spec']]> = description.compose
    ? description.compose.services.map((service) => [service.id, { type: 'compose' as const, image: service.image } as never])
    : spec.type === 'environment'
      ? Object.entries(spec.services)
      : [['Application', spec]];
  const probes = services.flatMap(([id, service]) =>
    (
      [
        ['readiness', 'ready' in service ? service.ready : undefined],
        ['health check', 'liveness' in service ? service.liveness?.probe : undefined]
      ] as const
    ).flatMap(([kind, probe]) => (probe?.type === 'command' ? [{ id, kind, probe }] : []))
  );
  const sources = [
    ...new Set([
      ...(spec.type === 'compose' ? [spec.cwd] : []),
      ...probes.flatMap(({ probe }) => (probe.cwd ? [probe.cwd] : [])),
      ...services.flatMap(([, service]) =>
        'cwd' in service && service.cwd ? [service.cwd] : 'directory' in service && service.directory ? [service.directory] : []
      )
    ])
  ];
  const inWorktree = (directory: string) =>
    !!projectDirectory && (directory === projectDirectory || directory.startsWith(`${projectDirectory}/`));
  return (
    <>
      <Section title="What runs">
        <Facts wraps>
          {services.map(([id, service]) => {
            // Where and when it runs, and when it counts as ready.
            const directory = 'cwd' in service && service.cwd ? service.cwd : 'directory' in service ? service.directory : undefined;
            const facts = [
              directory ? folderName(directory, projectDirectory) : undefined,
              'dependsOn' in service && service.dependsOn?.length ? `after ${service.dependsOn.join(', ')}` : undefined,
              service.type === 'job' ? (service.run === 'once' ? 'once, until its data is deleted' : 'every start') : undefined,
              readiness(service)
            ].filter((fact): fact is string => Boolean(fact));
            return (
              <Fact key={id} label={id} note={facts.length ? <FactLine facts={facts} /> : undefined}>
                {'command' in service && service.command ? <Text role="code">{commandText(service.command)}</Text> : 'url' in service && typeof service.url === 'string' ? <Text role="code">{service.url}</Text> : serviceSummary(service)}
              </Fact>
            );
          })}
          {probes.map(({ id, kind, probe }) => (
            <Fact key={`${id}:${kind}`} label={`${id} ${kind}`} note={probe.cwd ? folderName(probe.cwd, projectDirectory) : undefined}>
              <Text role="code">{commandText(probe.command)}</Text>
            </Fact>
          ))}
        </Facts>
      </Section>
      {sources.length ? (
        <Section title="Folders">
          <List>
            {sources.map((source) => (
              <Row key={source} name={inWorktree(source) ? 'Task worktree' : 'External folder'} end={<Text role="code" tone="soft" lines={1} title={source}>{shortenPath(source)}</Text>} steps={<CopyPath path={source} />} />
            ))}
          </List>
        </Section>
      ) : null}
      {description.secrets?.length ? (
        <Section title="Secrets">
          <List>{description.secrets.map((secret) => <Row key={secret.id} code name={secret.id} end={secretUses(secret.bindings)} />)}</List>
        </Section>
      ) : null}
    </>
  );
}

function serviceSummary(service: DescribedService | Description['spec']): string {
  if (service.type === 'postgres' || service.type === 'redis')
    return `${serviceTypeLabel(service.type)} managed by Preview, data kept after Stop`;
  if (service.type === 'attach' && 'url' in service && service.url)
    return typeof service.url === 'string' ? service.url : 'secret' in service.url ? `Secret ${service.url.secret}` : `Environment ${service.url.fromEnv}`;
  if (service.type === 'external-tcp' && 'host' in service) return `${service.host}:${service.port}`;
  if (service.type === 'preview' && 'name' in service) return `Preview ${service.name}${service.service ? `, service ${service.service}` : ''}`;
  if ('image' in service && service.image) return `${serviceTypeLabel(service.type)} ${service.image}`;
  if ('files' in service && Array.isArray(service.files)) return `Compose ${service.files.join(', ')}`;
  return serviceTypeLabel(service.type);
}

function readiness(service: DescribedService | Description['spec']): string | undefined {
  if ('readyPath' in service && service.readyPath) return `ready at ${service.readyPath}`;
  const probe = 'ready' in service ? service.ready : undefined;
  if (!probe) return undefined;
  if (probe.type === 'command') return undefined;
  return probe.type === 'http' ? `ready at ${probe.path}` : `ready when port ${probe.port} accepts connections`;
}

export function commandText(command: string[]): string {
  return command
    .map((argument) =>
      /\s/.test(argument) ? JSON.stringify(argument) : argument
    )
    .join(' ');
}
