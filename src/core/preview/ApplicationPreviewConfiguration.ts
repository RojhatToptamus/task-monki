import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import {
  parsePreviewSpec,
  type PreviewSpec,
  type PreviewDescription
} from 'previewhost';
import type {
  PreviewConfigurationFile,
  PreviewSourceRequirement
} from '../../shared/applicationPreview';
import { canonicalProspectivePath } from './PreviewPaths';
import { UserFacingError } from '../../shared/userFacingError';

export function parseConfigurationFile(text: string): PreviewSpec {
  if (Buffer.byteLength(text) > 65_536)
    throw new UserFacingError('Preview configuration exceeds 64 KiB.');
  const document = parseDocument(text);
  if (document.errors.length) {
    const line = document.errors[0]?.linePos?.[0]?.line;
    throw new UserFacingError(
      `Invalid YAML${line ? ` at line ${line}` : ''}. Open Configuration to correct it.`
    );
  }
  try {
    return parsePreviewSpec(document.toJS({ maxAliasCount: 0 }));
  } catch (error) {
    throw new UserFacingError(`The YAML does not match the Preview configuration format: ${configurationFormatReason(error)}`);
  }
}

const MAX_FORMAT_REASON_LENGTH = 300;

/** Previewhost's own reason, on one bounded line: the person and the agent correct the file from it. */
export function configurationFormatReason(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  return text.length > MAX_FORMAT_REASON_LENGTH ? `${text.slice(0, MAX_FORMAT_REASON_LENGTH - 1)}…` : text || 'invalid configuration.';
}

export function within(root: string, directory: string): boolean {
  const relative = path.relative(root, directory);
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** File paths remain portable. Only this runtime input receives local substitutions. */
export async function resolveConfigurationSources(
  file: PreviewConfigurationFile,
  worktree: string,
  repository: string,
  roots: readonly string[],
  locations: ReadonlyMap<string, { path: string; canonical: string }>
): Promise<{ spec: PreviewSpec; sources: PreviewSourceRequirement[] }> {
  const spec = parseConfigurationFile(file.text);
  const root = await fs.realpath(worktree);
  const sources: PreviewSourceRequirement[] = [];
  async function resolveSource(service: string, declaration: string) {
    const local = path.resolve(root, declaration);
    const external = !within(root, local);
    const selected = locations.get(declaration);
    const directory =
      selected?.path ??
      (external ? path.resolve(repository, declaration) : local);
    const canonical = await fs.realpath(directory).catch(() => undefined);
    const exists =
      !!canonical &&
      (await fs.stat(canonical).then(
        (stat) => stat.isDirectory(),
        () => false
      ));
    const unchanged = !selected || canonical === selected.canonical;
    const connected =
      exists &&
      unchanged &&
      (within(root, canonical!) ||
        roots.some((allowed) => within(allowed, canonical!)));
    // Where links lead decides it, not the path's text: `web/link` may lead out of the worktree,
    // to a folder that is there or not. A path that cannot be followed counts as outside.
    const located = canonical ?? (await canonicalProspectivePath(directory).catch(() => undefined));
    sources.push({
      service,
      declaration,
      directory,
      connected,
      ...(!exists ? { missing: true } : {}),
      ...(!located || !within(root, located) ? { outsideWorktree: true as const } : {})
    });
    // Keep the declared path until access is checked; a re-pointed selection
    // must not silently become a newly approved directory.
    return canonical && unchanged ? canonical : directory;
  }
  const entries =
    spec.type === 'environment'
      ? Object.entries(spec.services)
      : [['Application', spec] as const];
  for (const [id, service] of entries) {
    if ('cwd' in service) service.cwd = await resolveSource(id, service.cwd);
    if ('directory' in service)
      service.directory = await resolveSource(id, service.directory);
    const probes = [
      ['readiness', 'ready' in service ? service.ready : undefined],
      ['liveness', 'liveness' in service ? service.liveness?.probe : undefined]
    ] as const;
    for (const [kind, probe] of probes) {
      if (probe?.type === 'command' && probe.cwd)
        probe.cwd = await resolveSource(`${id} ${kind}`, probe.cwd);
    }
  }
  return { spec, sources };
}

/**
 * The id of what a configuration runs: its commands, folders, values and names, and the files of Compose that it leads
 * to. It is the same in every worktree of a project, and another one after any change. Undefined where a file of it
 * cannot be read.
 */
export async function previewKey(spec: PreviewSpec, worktree: string): Promise<string | undefined> {
  const root = await fs.realpath(worktree);
  // No path and no value of a configuration holds a NUL, so nothing else reads as a place in the worktree.
  const portable = (value: unknown): unknown => {
    if (typeof value === 'string') return value === root || value.startsWith(root + path.sep) ? `\0${value.slice(root.length)}` : value;
    if (Array.isArray(value)) return value.map(portable);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)).map(([key, entry]) => [key, portable(entry)]));
  };
  const exact = parsePreviewSpec(spec);
  try {
    const files = exact.type === 'compose' ? await Promise.all(exact.files.map((file) => fs.readFile(path.resolve(exact.cwd, file), 'utf8'))) : [];
    return createHash('sha256').update(JSON.stringify([portable({ ...exact, name: '' }), files])).digest('hex');
  } catch {
    return undefined;
  }
}

export function missingConnections(spec: PreviewSpec): string[] {
  if (spec.type !== 'environment') return [];
  return Object.entries(spec.services)
    .filter(
      ([, service]) =>
        ((service.type === 'attach' ||
          service.type === 'external-postgres' ||
          service.type === 'external-redis') &&
          !service.url) ||
        (service.type === 'external-tcp' && !service.port)
    )
    .map(([id]) => id);
}

/** Recover only fields a redacted description actually carries, as an unsaved proposal. */
export function reconcileRetainedConfiguration(
  file: PreviewConfigurationFile,
  description: PreviewDescription
) {
  const document = parseDocument(file.text);
  if (document.errors.length) return;
  const value = document.toJS({ maxAliasCount: 0 });
  if (
    !value ||
    typeof value !== 'object' ||
    value.type !== description.spec.type
  )
    return;
  const services =
    description.spec.type === 'environment'
      ? Object.entries(description.spec.services)
      : [['Application', description.spec] as const];
  const changes: string[] = [];
  const concealedKeys: string[] = [];
  for (const [id, node] of services) {
    const prefix = value.type === 'environment' ? ['services', id] : [];
    const saved = prefix.length ? value.services?.[id] : value;
    if (!saved || saved.type !== node.type) continue;
    for (const [key, entry] of Object.entries(node)) {
      // Defaults omitted from the file are intentional. A missing address is a
      // requirement; other settings are offered only when explicitly present.
      if (
        ![
          'url',
          'readyPath',
          'timeoutMs',
          'dependsOn',
          'run',
          'ready',
          'ports'
        ].includes(key) ||
        (key !== 'url' && !(key in saved))
      )
        continue;
      if (entry !== undefined && !isDeepStrictEqual(saved[key], entry)) {
        document.setIn([...prefix, key], entry);
        changes.push(`${key} in ${id}`);
      }
    }
    const bindings = 'bindings' in node ? node.bindings : undefined;
    for (const [key, binding] of Object.entries(bindings ?? {})) {
      if (!isDeepStrictEqual(saved.env?.[key], binding)) {
        document.setIn([...prefix, 'env', key], binding);
        changes.push(`${key} in ${id}`);
      }
    }
    const keys =
      'envKeys' in node
        ? node.envKeys
        : id === 'Application'
          ? description.envKeys
          : undefined;
    for (const key of keys ?? [])
      if (!(key in (bindings ?? {})) && !(key in (saved.env ?? {})))
        concealedKeys.push(`${key} in ${id}`);
  }
  return changes.length || concealedKeys.length
    ? { text: document.toString(), changes, concealedKeys }
    : undefined;
}
