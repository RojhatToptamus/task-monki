import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { applicationPreviewStatus } from '../model/applicationPreviewStatus';
import { visiblePreviewInstances, type PreviewInstanceFilter } from '../model/previewInstances';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Tabs } from '../parts/Tabs';
import { Card } from '../parts/Card';
import { FactLine, Line } from '../parts/Line';
import { State } from '../parts/State';
import { Table } from '../parts/Table';
import { Text } from '../parts/Text';
import { inkOf } from './ink';
import { message } from './preview/previewPresentation';
import { useHost } from './hostContext';
import { useKept } from './kept';
import { SearchField } from '../parts/SearchField';
import { RowsSkeleton, Skeleton } from '../parts/Skeleton';
import { Notice } from '../parts/Notice';
import { Page } from '../parts/Page';
import { Empty } from '../parts/Empty';
import { pieces } from '../parts/piece';
import { useAction } from '../parts/useAction';

const filters = [
  ['all', 'All'], ['active', 'Active'], ['attention', 'Needs attention'], ['inactive', 'Inactive']
] as const;

export interface PreviewsPageState {
  query: string;
  filter: PreviewInstanceFilter;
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
      await ops.openApplicationPreview({ taskId: instance.taskId, worktreeId: instance.worktreeId, attemptId: instance.status.active.id });
    } catch (error) {
      setActionError({ worktreeId: instance.worktreeId, message: message(error) });
    } finally {
      setOpeningId(undefined);
    }
  }
  const visible = visiblePreviewInstances(instances ?? [], state.query, state.filter);
  const failed = actionError && visible.find((instance) => instance.worktreeId === actionError.worktreeId);
  return (
    <Page
      title="Previews"
      actions={<IconButton icon="again" label="Refresh previews" busy={again.state().busy} onPress={() => void again.run(() => refresh.current())} />}
      tabs={<Line end={<SearchField ref={search} label="Search previews" value={state.query} onChange={(query) => onStateChange({ ...state, query })} />}>
        <Tabs label="Filter previews" value={state.filter} onChange={(filter) => onStateChange({ ...state, filter })}
          options={filters.map(([value, label]) => ({ value, label, id: `previews-${value}`, panelId: 'previews-list' }))} />
      </Line>}
      panel={{ id: 'previews-list', tab: `previews-${state.filter}` }}
      notice={readError ? (
        <Notice action={<Button state={again.state()} busy="Retrying…" onPress={() => void again.run(() => refresh.current())}>Retry</Button>}>{readError}{instances?.length ? ' This was the last known state.' : ''}</Notice>
      ) : failed ? <Notice>{`${failed.repositoryName}: ${actionError.message}`}</Notice> : undefined}
      busy={!loaded && !readError}
      keeps={scrollPosition}
    >
      {!loaded ? (readError ? null : <Skeleton><RowsSkeleton lines={2} /></Skeleton>)
        : !instances.length ? <Empty>No previews</Empty>
        : !visible.length ? <Empty action={<Button onPress={() => { onStateChange({ ...state, query: '', filter: 'all' }); search.current?.focus(); }}>Clear filters</Button>}>No previews match</Empty>
        : <Card>
          <Table
            label="Previews"
            columns={['Project', 'Status', { label: 'Actions', kind: 'steps' }]}
            rows={visible.map((instance) => {
              const status = applicationPreviewStatus(instance.status, instance.approvalPending);
              const owner = instance.kind === 'design' ? 'Design' : instance.isCurrentWorktree ? 'preview' : 'task';
              const kind = !instance.isCurrentWorktree ? 'Earlier worktree' : instance.kind === 'design' ? 'Design' : undefined;
              return {
                key: instance.worktreeId,
                label: `Open ${owner}: ${instance.title}${instance.isCurrentWorktree ? '' : ` (${instance.branch})`}`,
                and: { 'data-task-id': instance.taskId, 'data-worktree-id': instance.worktreeId },
                onOpen: (press) => openOwner(instance, press),
                note: <FactLine facts={[instance.title, <Text role="code" title={instance.branch}>{instance.branch}</Text>]} />,
                cells: [
                  kind ? <FactLine facts={[instance.repositoryName, <Text role="note">{kind}</Text>]} /> : instance.repositoryName,
                  <Line><State tone={inkOf(status.tone)}>{status.label}</State>{status.note ? <Text role="note">{status.note}</Text> : null}</Line>,
                  instance.status.active && instance.status.url ? <Button disabled={Boolean(openingId)} onPress={(event) => { event.stopPropagation(); void openApp(instance); }}>Open app</Button> : null
                ]
              };
            })}
          />
        </Card>}
    </Page>
  );
}
