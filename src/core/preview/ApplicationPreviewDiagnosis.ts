import fs from 'node:fs/promises';
import {
  analyzePreviewFrameworkCapabilities,
  inspectPreviewFrameworkRepositoryFacts
} from './generation/PreviewFrameworkCapabilities';
import path from 'node:path';
import { readContainedFile } from './containedFile';
import type {
  PreviewStatus,
  PreviewDescription
} from 'previewhost';
import type { PreviewHost } from './PreviewHost';
import type { PreviewDiagnosis } from '../../shared/applicationPreview';

/** Recommendations are evidence, not permission to change or execute configuration. */
export async function diagnosePreviewFailure(
  runtime: Pick<PreviewHost, 'logs' | 'describe'>,
  name: string,
  status: PreviewStatus,
  file?: PreviewDescription
): Promise<PreviewDiagnosis | undefined> {
  const attempt = status.latest;
  if (!attempt || attempt.state !== 'failed') return;
  const service = Object.entries(attempt.services ?? {}).find(
    ([, node]) => node.state === 'failed'
  )?.[0];
  const error = service
    ? (attempt.services?.[service]?.error ?? attempt.error)
    : attempt.error;
  const logs = await runtime
    .logs(name, attempt.id, { source: service, maxBytes: 4096 })
    .catch(() => undefined);
  const description = await runtime
    .describe(name, attempt.id)
    .catch(() => file);
  const spec = description?.spec;
  const node =
    spec?.type === 'environment'
      ? spec.services[service ?? spec.primary]
      : spec;
  const observed = error?.message ?? 'The preview stopped before it was ready.';
  const text = `${observed}\n${logs?.text ?? ''}`;
  const subject = service ?? 'Application';
  const exitCode = /exit(?:ed)?(?: with code)? \(?(\d+)\)?/i.exec(observed)?.[1];
  // START_FAILED also covers steps that ran and exited; only the message says whether a process existed.
  const neverRan = !exitCode && /could not start|ENOENT/i.test(observed);
  const notStarted = Object.entries(attempt.services ?? {})
    .filter(([id, node]) => id !== service && ['skipped', 'canceled'].includes(node.state))
    .map(([id]) => id);
  const result: PreviewDiagnosis = {
    attemptId: attempt.id,
    service,
    title: neverRan
      ? `${subject} could not start`
      : exitCode
        ? `${subject} exited with code ${exitCode}`
        : error?.code === 'TIMEOUT'
          ? `${subject} did not become ready in time`
          : `${subject} failed`,
    summary:
      status.active && status.url
        ? `The previous version still runs at ${status.url}.`
        : notStarted.length
          ? `${notStarted.join(', ')} did not start.`
          : 'Nothing is running.',
    action: 'agent',
    actionLabel: 'Investigate with Preview agent',
    observed,
    unknown:
      'Commands may have changed files or data. Stopping does not undo that.',
    excerpt: excerptOf(logs?.truncated ? logs.text.slice(logs.text.indexOf('\n') + 1) : logs?.text, observed, service ? undefined : name)
  };
  if (error?.code === 'SUPERVISOR_FAILED') {
    result.title = 'Preview could not start';
    result.action = 'logs';
    result.actionLabel = 'Open logs';
    result.summary = 'None of the project’s commands ran.';
  } else if (error?.code?.startsWith('SECRET_')) {
    result.title = 'A secret is missing or locked';
    result.action = 'secrets';
    result.actionLabel = 'Open secrets';
  } else if (error?.code === 'SOURCE_DENIED') {
    result.title = 'A folder is not connected';
    result.action = 'source';
    result.actionLabel = 'Connect the folder';
  } else if (error?.code === 'CLEANUP_INCOMPLETE') {
    result.title = 'The previous run did not stop';
    result.action = 'cleanup';
    result.actionLabel = 'Stop it again';
  } else if (
    /(?:no such image|image .*not found|image .*missing|pull access denied)/i.test(
      text
    )
  ) {
    result.title = 'A Docker image is missing';
    const image =
      /(?:image[ :]+)["']?([a-z0-9][a-z0-9._/-]*(?::[a-z0-9._-]+)?)/i.exec(
        text
      )?.[1];
    if (image) {
      result.action = 'image';
      result.actionLabel = 'Copy the docker pull command';
      result.command = `docker pull ${image}`;
    }
  } else if (
    /docker.*(?:socket|daemon|connect|unavailable)|connect.*docker/i.test(text)
  ) {
    result.title = 'Docker is not running';
    result.action = 'docker';
    result.actionLabel = 'Start again';
    result.summary =
      'Start Docker, then start the preview again.';
  } else if (
    /relation .*already exists|migration.*failed|Traceback|SyntaxError|TypeError|ReferenceError/i.test(
      text
    )
  ) {
    result.title = `${service ?? 'Application'} stopped with an error`;
    result.action = 'task-agent';
    result.actionLabel = 'Send to task agent';
  } else if (
    /ENOENT|exited \(127\)|exit(?:ed)?(?: with code)? 127|command not found/i.test(
      text
    ) &&
    node &&
    'command' in node &&
    node.command &&
    'cwd' in node &&
    node.cwd
  ) {
    const command = node.command;
    const projectCommand =
      command[0]?.includes('node_modules/.bin/') ||
      (/^(npm|pnpm|yarn)$/.test(command[0] ?? '') && command.includes('run'));
    const manifest = await fs.access(path.join(node.cwd, 'package.json')).then(
      () => true,
      () => false
    );
    const lock = (
      await Promise.all(
        ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].map((file) =>
          fs.access(path.join(node.cwd!, file)).then(
            () => true,
            () => false
          )
        )
      )
    ).some(Boolean);
    const hasInstall =
      spec?.type === 'environment' &&
      Object.values(spec.services).some(
        (other) =>
          other.type === 'job' &&
          other.cwd === node.cwd &&
          other.command?.some((arg) => ['ci', 'install'].includes(arg))
      );
    if (projectCommand && manifest && lock && !hasInstall) {
      result.title = 'Project dependencies need an install step';
      result.action = 'install';
      result.actionLabel = 'Add install step';
    } else result.title = 'The command was not found';
  } else if (
    error?.code === 'TIMEOUT' &&
    /connection refused|ECONNREFUSED|closed before headers/i.test(text)
  ) {
    result.title = 'The app did not answer on its port';
    result.unknown =
      'The command must listen on the port in PORT and the address in HOST.';
  } else if (error?.code === 'TIMEOUT' && /\b50[0-9]\b/.test(text)) {
    result.title = 'The app answered with an error';
    result.unknown =
      'The app’s own logs say why.';
  } else if (error?.code === 'TIMEOUT' && /\b404\b/.test(text)) {
    result.title = 'The page that shows it is ready was not found';
    result.action = 'readiness';
    result.actionLabel = 'Edit the readiness path';
  }
  if (
    result.action !== 'install' &&
    node &&
    'command' in node &&
    node.command &&
    'cwd' in node &&
    node.cwd &&
    /^(npm|pnpm|yarn)$/.test(node.command[0] ?? '') &&
    node.command.includes('dev')
  ) {
    try {
      const manifest = await readContainedFile(node.cwd, 'package.json', 65_536);
      if (manifest !== undefined) {
        const facts = await inspectPreviewFrameworkRepositoryFacts(node.cwd);
        const capability = analyzePreviewFrameworkCapabilities(
          [{ path: 'package.json', content: manifest }],
          facts
        ).analyses[0];
        if (
          capability?.compatiblePreviewCommand &&
          capability.conflicts.some(
            (conflict) =>
              conflict.code === 'FIXED_PORT' ||
              conflict.code === 'HTTPS_LISTENER'
          )
        ) {
          result.title = 'The dev script fixes its own port or uses HTTPS';
          result.action = 'command';
          result.actionLabel = 'Use a command that works';
          result.observed +=
            '\n' +
            capability.conflicts.map((conflict) => conflict.detail).join(' ');
          result.command = capability.compatiblePreviewCommand.join(' ');
          result.summary = 'Preview gives the app its port and uses HTTP.';
        }
      }
    } catch {
      // Missing or unreadable project evidence must not hide the runtime failure.
    }
  }
  return result;
}

/**
 * The last lines of the service's own output, preferring the last line that names an error. An
 * application's own lines read without the runtime's label for it (`source`), as Logs shows them.
 * A tail read from further back than it keeps starts after its first line, which may be cut.
 */
function excerptOf(text: string | undefined, observed: string, source?: string): string | undefined {
  const label = source ? `[${source}] ` : undefined;
  const lines = (text ?? '')
    .split('\n')
    .map((line) => (label && line.startsWith(label) ? line.slice(label.length) : line).trimEnd())
    .filter((line) => line.trim() && line.trim() !== observed.trim());
  if (!lines.length) return undefined;
  const tail = lines.slice(-24);
  let at = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (/\b(error|exception|fatal|cannot|not found|failed|refused|denied)\b/i.test(tail[i]!)) {
      at = i;
      break;
    }
  }
  return (at >= 0 ? tail.slice(at, at + 2) : tail.slice(-2)).join('\n');
}
