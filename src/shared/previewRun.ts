import type { PreviewDescription } from 'previewhost';

type Spec = PreviewDescription['spec'];
type Service = Spec | (Spec extends infer One ? One extends { type: 'environment'; services: infer Services } ? Services[keyof Services] : never : never);

/** One thing that a preview runs: its name, what it is or its command, and where, when and until when. */
export interface PreviewRunPart {
  name: string;
  words: string;
  /** `words` is a command or an address. */
  code?: true;
  facts: string[];
}

/** What fits on a card in a chat. A longer one is approved on the page of the preview, which shows all of it. */
export const PREVIEW_RUN_LIMITS = { parts: 24, name: 200, words: 2_000, fact: 400 } as const;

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
  return type.replaceAll('-', ' ').replace(/^./, (value) => value.toUpperCase());
}

/** Where a command runs, if that is not the folder of the project itself, which the words around it name. */
function folderFact(directory: string, projectDirectory?: string): string | undefined {
  if (directory === projectDirectory) return undefined;
  if (projectDirectory && directory.startsWith(`${projectDirectory}/`)) return `in the folder ${directory.slice(projectDirectory.length + 1)}`;
  return `in ${directory.split('/').filter(Boolean).at(-1) ?? directory}, outside of the project`;
}

export function commandText(command: string[]): string {
  return command.map((argument) => (/\s/.test(argument) ? JSON.stringify(argument) : argument)).join(' ');
}

function serviceSummary(service: Service): string {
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

function readiness(service: Service): string | undefined {
  const answers = (path: string) => `ready once ${path === '/' ? 'the start page' : path} answers`;
  if ('readyPath' in service && service.readyPath) return answers(service.readyPath);
  const probe = 'ready' in service ? service.ready : undefined;
  if (!probe || probe.type === 'command') return undefined;
  return probe.type === 'http' ? answers(probe.path) : `ready once port ${probe.port} answers`;
}

function servicesOf({ spec, compose }: PreviewDescription): Array<[string, Service]> {
  return compose ? compose.services.map(({ id, image }) => [id, { type: 'compose', image } as never])
    : spec.type === 'environment' ? Object.entries(spec.services) : [['Application', spec]];
}

const probesOf = (services: ReadonlyArray<[string, Service]>) => services.flatMap(([id, service]) =>
  ([['readiness', 'ready' in service ? service.ready : undefined], ['health check', 'liveness' in service ? service.liveness?.probe : undefined]] as const)
    .flatMap(([kind, probe]) => (probe?.type === 'command' ? [{ id, kind, probe }] : [])));

/** Everything that a preview runs, without the values of its variables: what a person approves. */
export function previewRunParts(description: PreviewDescription, projectDirectory?: string): PreviewRunPart[] {
  const services = servicesOf(description);
  return [
    ...services.map(([name, service]): PreviewRunPart => {
      // Where and when it runs, and when it counts as ready.
      const directory = 'cwd' in service && service.cwd ? service.cwd : 'directory' in service ? service.directory : undefined;
      const facts = [
        directory ? folderFact(directory, projectDirectory) : undefined,
        'dependsOn' in service && service.dependsOn?.length ? `after ${service.dependsOn.join(', ')}` : undefined,
        service.type === 'job' ? (service.run === 'once' ? 'only once, until its data is deleted' : 'at every start') : undefined,
        readiness(service)
      ].filter((fact) => fact !== undefined);
      return 'command' in service && service.command ? { name, words: commandText(service.command), code: true, facts }
        : 'url' in service && typeof service.url === 'string' ? { name, words: service.url, code: true, facts } : { name, words: serviceSummary(service), facts };
    }),
    ...probesOf(services).map(({ id, kind, probe }): PreviewRunPart => ({
      name: `${id} ${kind}`, words: commandText(probe.command), code: true, facts: [probe.cwd ? folderFact(probe.cwd, projectDirectory) : undefined].filter((fact) => fact !== undefined)
    }))
  ];
}

/** The folders that a preview works in. */
export function previewRunFolders(description: PreviewDescription): string[] {
  const { spec } = description;
  const services = servicesOf(description);
  return [...new Set([
    ...(spec.type === 'compose' ? [spec.cwd] : []), ...probesOf(services).flatMap(({ probe }) => (probe.cwd ? [probe.cwd] : [])),
    ...services.flatMap(([, service]) => ('cwd' in service && service.cwd ? [service.cwd] : 'directory' in service && service.directory ? [service.directory] : []))
  ])];
}

/** The facts of a part as one line. */
export const factLine = (facts: readonly string[]): string => facts.join(', ').replace(/^./u, (first) => first.toUpperCase());

export const isInWorktree = (directory: string, projectDirectory: string | undefined) =>
  Boolean(projectDirectory) && (directory === projectDirectory || directory.startsWith(`${projectDirectory}/`));

/** All of a run for a card that asks to start it, or nothing where it does not fit there whole. */
export function previewRunCard(description: PreviewDescription, projectDirectory: string): PreviewRunPart[] | undefined {
  const parts: PreviewRunPart[] = [
    ...previewRunParts(description, projectDirectory),
    ...previewRunFolders(description).filter((folder) => !isInWorktree(folder, projectDirectory)).map((folder): PreviewRunPart => ({ name: 'External folder', words: folder, code: true, facts: [] })),
    ...(description.secrets ?? []).map(({ id, bindings }): PreviewRunPart => ({ name: 'Secret', words: id, code: true, facts: [secretUses(bindings)] }))
  ];
  const { parts: most, name, words, fact } = PREVIEW_RUN_LIMITS;
  const fits = parts.length <= most && parts.every((part) => part.name.length <= name && part.words.length <= words && part.facts.every((one) => one.length <= fact));
  return fits ? parts : undefined;
}

/** The secrets that something reads: each by its name, with the variables that get it. */
export function secretUses(bindings: ReadonlyArray<{ key: string; service?: string }>): string {
  return bindings.map((binding) => (binding.service ? `${binding.key} in ${binding.service}` : binding.key)).join(', ');
}
