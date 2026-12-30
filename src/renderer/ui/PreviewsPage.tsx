import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { previewGroups, type ShownPreview } from '../model/previewInstances';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Card } from '../parts/Card';
import { FactLine, Line } from '../parts/Line';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { State } from '../parts/State';
import { Text } from '../parts/Text';
import { inkOf } from './ink';
import { openPreviewAddress } from './preview/PreviewAddress';
import { expected, message } from './preview/previewPresentation';
import { useHost } from './hostContext';
import { useKept } from './kept';
import { SearchField } from '../parts/SearchField';
import { RowsSkeleton, Skeleton } from '../parts/Skeleton';
import { ActionError, Notice } from '../parts/Notice';
import { Page } from '../parts/Page';
import { Empty } from '../parts/Empty';
import { pieces } from '../parts/piece';
import { useAction } from '../parts/useAction';

export interface PreviewsPageState {
  query: string;
  selectedWorktreeId?: string;
}

export function PreviewsPage({ state, onStateChange, scrollPosition, onOpen }: {
  state: PreviewsPageState;
  onStateChange(state: PreviewsPageState): void;
  scrollPosition: RefObject<number>;
  onOpen(instance: ApplicationPreviewInstance, trigger: HTMLElement): void;
}) {
  const host = useHost();
  const { ops } = host;
  const [instances, setInstances] = useKept<ApplicationPreviewInstance[]>(host, 'previews');
  const [readError, setReadError] = useState<string>();
  const [openingId, setOpeningId] = useState<string>();
  const [actionError, setActionError] = useState<{ worktreeId: string; message: string }>();
  const search = useRef<HTMLInputElement>(null);
  const returnWorktreeId = useRef(state.selectedWorktreeId);
  // The page reads by itself too, and only a read that the person asked for shows on its button.
  const again = useAction();
  const refresh = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    let disposed = false;
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout>;
    function read(): Promise<void> {
      if (disposed || document.visibilityState !== 'visible') return Promise.resolve();
      clearTimeout(timer);
      return running ??= list();
    }
    async function list() {
      try {
        const result = await ops.listApplicationPreviews();
        if (!disposed) {
          setInstances(result);
          setReadError(undefined);
        }
      } catch (error) {
        if (!disposed) setReadError(message(error));
      } finally {
        running = undefined;
        if (!disposed) timer = setTimeout(() => void read(), 2000);
      }
    }
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void read();
    };
    refresh.current = read;
    void read();
    document.addEventListener('visibilitychange', visible);
    return () => {
      disposed = true;
      clearTimeout(timer);
      refresh.current = async () => undefined;
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
  const loaded = instances !== undefined;
  useLayoutEffect(() => {
    const id = returnWorktreeId.current;
    const focused = document.activeElement;
    if (!loaded || !id || (focused !== document.body && focused !== document.querySelector(pieces('app')))) return;
    [...document.querySelectorAll<HTMLElement>('[data-worktree-id]')].find((press) => press.dataset.worktreeId === id)?.focus({ preventScroll: true });
  }, [loaded]);
  function openOwner(instance: ApplicationPreviewInstance, trigger: HTMLElement) {
    onStateChange({ ...state, selectedWorktreeId: instance.worktreeId });
    onOpen(instance, trigger);
  }
  async function openApp(instance: ApplicationPreviewInstance) {
    if (!instance.status.active || openingId) return;
    setOpeningId(instance.worktreeId);
    setActionError(undefined);
    try {
      await openPreviewAddress(ops, { taskId: instance.taskId, worktreeId: instance.worktreeId, attemptId: instance.status.active.id });
    } catch (error) {
      setActionError({ worktreeId: instance.worktreeId, message: message(error) });
    } finally {
      setOpeningId(undefined);
    }
  }
  const stop = useAction<string>();
  const refreshStep = useRef<HTMLButtonElement>(null);
  const stopApp = (instance: ApplicationPreviewInstance) => void stop.run(async () => {
    await ops.stopApplicationPreview({ taskId: instance.taskId, expected: expected(instance.status) });
    await refresh.current();
    // Its card is gone, and the keyboard goes on from the page.
    window.requestAnimationFrame(() => { if (document.activeElement === document.body) refreshStep.current?.focus(); });
  }, instance.worktreeId);
  const { running, looks, stopped } = previewGroups(instances ?? [], state.query);
  const failed = actionError && running.find(({ instance }) => instance.worktreeId === actionError.worktreeId)?.instance;
  /** What it is, and the marks by which the page finds it when the person comes back. */
  const marks = (instance: ApplicationPreviewInstance) => ({ 'data-task-id': instance.taskId, 'data-worktree-id': instance.worktreeId });
  const label = (instance: ApplicationPreviewInstance) => {
    const owner = instance.kind === 'design' ? 'Design' : instance.isCurrentWorktree ? 'preview' : 'task';
    return `Open ${owner}: ${instance.title}${instance.isCurrentWorktree ? '' : ` (${instance.branch})`}`;
  };
  const about = (instance: ApplicationPreviewInstance) => {
    const kind = !instance.isCurrentWorktree ? 'Earlier worktree' : instance.kind === 'design' ? 'Design' : undefined;
    return <FactLine facts={[instance.repositoryName, ...(kind ? [kind] : []), <Text role="code" title={instance.branch}>{instance.branch}</Text>]} />;
  };
  const rows = (shown: readonly ShownPreview[], name: string) => shown.length ? (
    <Section title={name}><List label={name}>
      {shown.map(({ instance, status }) => (
        <Row key={instance.worktreeId} name={instance.title} label={label(instance)} and={marks(instance)} onPress={(press) => openOwner(instance, press)} note={about(instance)}
          end={<State tone={inkOf(status.tone)}>{status.label}</State>} />
      ))}
    </List></Section>
  ) : null;
  return (
    <Page
      title="Previews"
      width="column"
      actions={<>
        {instances?.length ? <SearchField ref={search} label="Search previews" value={state.query} onChange={(query) => onStateChange({ ...state, query })} /> : null}
        <IconButton ref={refreshStep} icon="again" label="Refresh previews" busy={again.state().busy} onPress={() => void again.run(() => refresh.current())} />
      </>}
      notice={readError ? (
        <Notice action={<Button state={again.state()} busy="Retrying…" onPress={() => void again.run(() => refresh.current())}>Retry</Button>}>{readError}{instances?.length ? ' This was the last known state.' : ''}</Notice>
      ) : failed ? <Notice>{`${failed.repositoryName}: ${actionError.message}`}</Notice> : undefined}
      busy={!loaded && !readError}
      keeps={scrollPosition}
    >
      {!loaded ? (readError ? null : <Skeleton><RowsSkeleton lines={2} /></Skeleton>)
        : !instances.length ? <Empty>No previews</Empty>
        : !running.length && !looks.length && !stopped.length ? <Empty action={<Button onPress={() => { onStateChange({ ...state, query: '' }); search.current?.focus(); }}>Clear the search</Button>}>No previews match</Empty>
        : <>
          {/* What runs is what the person works with, so it is an object. */}
          {running.length ? <Section title="Running"><Stack gap="items">
            {running.map(({ instance, status }, index) => (
              <Card key={instance.worktreeId} title={instance.title} note={<Stack gap="lines">
                {about(instance)}
                <Line><State tone={inkOf(status.tone)}>{status.label}</State>{status.note ? <Text role="note">{status.note}</Text> : null}</Line>
              </Stack>} steps={<>
                {instance.status.active && instance.status.url ? <Button {...(index ? {} : { look: 'main' as const })} disabled={Boolean(openingId)} onPress={() => void openApp(instance)}>Open app</Button> : null}
                <Button label={label(instance)} and={marks(instance)} onPress={(event) => openOwner(instance, event.currentTarget)}>{instance.kind === 'design' ? 'Open Design' : instance.isCurrentWorktree ? 'Open preview' : 'Open task'}</Button>
                {/* The host stops what the task has now. An earlier worktree is stopped from its task. */}
                {instance.isCurrentWorktree && instance.status.active ? <Button label={`Stop ${instance.title}`} state={stop.state(instance.worktreeId)} busy="Stopping…" disabled={Boolean(stop.running)} onPress={() => stopApp(instance)}>Stop</Button> : null}
              </>}><ActionError error={stop.state(instance.worktreeId).error} /></Card>
            ))}
          </Stack></Section> : null}
          {rows(looks, 'To look at')}
          {rows(stopped, 'Stopped')}
        </>}
    </Page>
  );
}
