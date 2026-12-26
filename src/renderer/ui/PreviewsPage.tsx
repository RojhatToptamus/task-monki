import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from '../parts/Icon';
import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { applicationPreviewStatus } from '../model/applicationPreviewStatus';
import { visiblePreviewInstances, type PreviewInstanceFilter } from '../model/previewInstances';
import { Tabs } from '../parts/Tabs';
import { Chip } from '../parts/State';
import { Tooltip } from '../parts/Tooltip';
import { message } from './preview/previewPresentation';
import { useHost } from './hostContext';
import { useKept } from './kept';
import { SearchField } from '../parts/SearchField';
import { RowsSkeleton, Skeleton } from '../parts/Skeleton';
import { Notice } from '../parts/Notice';
import { PageHead } from '../parts/Page';
import { Empty } from '../parts/Empty';
import { pieces, unseen } from '../parts/piece';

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
  const [reading, setReading] = useState(false);
  const [openingId, setOpeningId] = useState<string>();
  const [actionError, setActionError] = useState<{ worktreeId: string; message: string }>();
  const scroll = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const returnWorktreeId = useRef(state.selectedWorktreeId);
  const refresh = useRef<() => void>(() => undefined);
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (disposed || inFlight || document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      inFlight = true;
      setReading(true);
      try {
        const result = await ops.listApplicationPreviews();
        if (!disposed) {
          setInstances(result);
          setReadError(undefined);
        }
      } catch (error) {
        if (!disposed) setReadError(message(error));
      } finally {
        inFlight = false;
        if (!disposed) {
          setReading(false);
          timer = setTimeout(() => void read(), 2000);
        }
      }
    }
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void read();
    };
    refresh.current = () => void read();
    void read();
    document.addEventListener('visibilitychange', visible);
    return () => {
      disposed = true;
      clearTimeout(timer);
      refresh.current = () => undefined;
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
  const loaded = instances !== undefined;
  useLayoutEffect(() => {
    if (!loaded || !scroll.current) return;
    scroll.current.scrollTop = scrollPosition.current;
    const focused = document.activeElement;
    const appRoot = scroll.current.closest(pieces('app'));
    if (focused !== document.body && focused !== appRoot) return;
    const target = Array.from(scroll.current.querySelectorAll<HTMLButtonElement>('[data-worktree-id]'))
      .find(button => button.dataset.worktreeId === returnWorktreeId.current);
    target?.focus({ preventScroll: true });
  }, [loaded, scrollPosition]);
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
  return (
    <main className="tm-main tm-previews">
      <PageHead title="Previews" actions={(
        <Tooltip label="Refresh">
          <button type="button" className="tm-iconbtn" aria-label="Refresh previews" disabled={reading} onClick={() => refresh.current()}><Icon name="again" /></button>
        </Tooltip>
      )} />
      <div className="tm-previews__toolbar">
        <Tabs label="Filter previews" value={state.filter} onChange={(filter) => onStateChange({ ...state, filter })}
          options={filters.map(([value, label]) => ({ value, label, id: `previews-${value}`, panelId: 'previews-list' }))} />
        <SearchField ref={search} label="Search previews" value={state.query} onChange={(query) => onStateChange({ ...state, query })} />
      </div>
      {readError ? <Notice place="page" action={<button type="button" className="ghost-button button--sm" disabled={reading} onClick={() => refresh.current()}>Retry</button>}>
        {readError}{instances?.length ? ' This was the last known state.' : ''}
      </Notice> : null}
      <div ref={scroll} className="tm-previews__list" id="previews-list" role="tabpanel" aria-busy={!loaded && !readError ? true : undefined}
        aria-labelledby={`previews-${state.filter}`}
        onScroll={(event) => { scrollPosition.current = event.currentTarget.scrollTop; }}>
        {!loaded && !readError ? <Skeleton><RowsSkeleton lines={2} /></Skeleton>
          : !instances?.length && !readError ? <Empty>No previews</Empty> : !visible.length && loaded ? <Empty action={<button type="button" className="outline-button button--sm" onClick={() => { onStateChange({ ...state, query: '', filter: 'all' }); search.current?.focus(); }}>Clear filters</button>}>No previews match</Empty> : visible.length ? <div className="tm-table tm-previews__table"><table>
            <thead><tr><th scope="col">Project</th><th scope="col" className="tm-previews__status-col">Status</th><th scope="col" className="tm-table__actions"><span {...unseen}>Actions</span></th></tr></thead>
            <tbody>{visible.map((instance) => {
              const status = applicationPreviewStatus(instance.status, instance.approvalPending);
              const owner = instance.kind === 'design' ? 'Design' : instance.isCurrentWorktree ? 'preview' : 'task';
              const context = `${instance.title}${instance.isCurrentWorktree ? '' : ` (${instance.branch})`}`;
              return <tr key={instance.worktreeId}>
                <td><button type="button" className="tm-previews__identity" data-task-id={instance.taskId} data-worktree-id={instance.worktreeId}
                  aria-label={`Open ${owner}: ${context}`}
                  onClick={(event) => openOwner(instance, event.currentTarget)}>
                  <span className="tm-previews__project"><span title={instance.repositoryName}>{instance.repositoryName}</span><span className="tm-previews__kind">{!instance.isCurrentWorktree ? 'Earlier worktree' : instance.kind === 'design' ? 'Design' : null}</span></span>
                  <span className="tm-previews__context"><code title={instance.branch}>{instance.branch}</code><span title={instance.title}>{instance.title}</span></span>
                </button></td>
                <td><div className="tm-previews__status"><Chip label={status.label} tone={status.tone} />
                  {status.note ? <span>{status.note}</span> : null}</div></td>
                <td className="tm-table__actions"><div className="tm-previews__actions">
                  {instance.status.active && instance.status.url ? <button type="button" className="outline-button button--sm"
                    disabled={Boolean(openingId)} onClick={() => void openApp(instance)}>Open app</button> : null}
                  <Tooltip label={`View ${owner}`}>
                    <button type="button" className="tm-iconbtn" aria-label={`View ${owner}: ${context}`}
                      onClick={(event) => openOwner(instance, event.currentTarget)}><Icon name="chevron-right" /></button>
                  </Tooltip>
                </div><Notice>{actionError?.worktreeId === instance.worktreeId ? actionError.message : null}</Notice></td>
              </tr>;
            })}</tbody>
          </table></div> : null}
      </div>
    </main>
  );
}
