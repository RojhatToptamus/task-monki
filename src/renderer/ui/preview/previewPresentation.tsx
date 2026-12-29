import type {
  ConfigurationBindingsInspection,
  PreviewStatus,
  ServiceStatus
} from 'previewhost';
import { factLine, isInWorktree, previewRunFolders, previewRunParts, secretUses } from '../../../shared/previewRun';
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

type Description = ConfigurationBindingsInspection['description'];

/** What runs and what it can reach, without the values of its variables: what a person approves. */
export function PreviewRunReview({ description, projectDirectory }: { description: Description; projectDirectory?: string }) {
  const folders = previewRunFolders(description);
  return (
    <>
      <Section title="What runs">
        <Facts wraps>
          {previewRunParts(description, projectDirectory).map(({ name, words, code, facts }) => (
            <Fact key={name} label={name} note={factLine(facts) || undefined}>{code ? <Text role="code">{words}</Text> : words}</Fact>
          ))}
        </Facts>
      </Section>
      {folders.length ? (
        <Section title="Folders">
          <List>
            {folders.map((source) => (
              <Row key={source} name={isInWorktree(source, projectDirectory) ? 'Task worktree' : 'External folder'} end={<Text role="code" tone="soft" lines={1} title={source}>{shortenPath(source)}</Text>} steps={<CopyPath path={source} />} />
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
