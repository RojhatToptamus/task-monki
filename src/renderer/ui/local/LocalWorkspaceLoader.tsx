import { Component, lazy, memo, Suspense, useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { engineView, StoppedBlock, StoppedNotice, type EngineView } from '../EngineStatus';
import { LocalWorkspaceContext } from './localWorkspace';
import type { LocalParts, LocalWorkspaceProps, LocalWorkspaceState } from './LocalWorkspaceRoot';

/** This computer's workspace's code did not load: the page has none of its parts until it reloads. */
class LocalWorkspaceLoadError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : 'This computer\'s workspace did not load.');
    this.name = 'LocalWorkspaceLoadError';
  }
}

// Its own chunk: a page without This computer (the browser's) never downloads it. It renders again
// only when the app gives it something new, not when it has just given the app its parts.
const LocalWorkspaceRoot = lazy(() => import('./LocalWorkspaceRoot').then(
  (module) => ({ default: memo(module.LocalWorkspaceRoot) }),
  (reason: unknown) => { throw new LocalWorkspaceLoadError(reason); }
));

/** What the workspace last gave the app; the app's frame reads it where it always renders. */
function workspaceStore() {
  let state: LocalWorkspaceState | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: LocalWorkspaceState) {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}

/**
 * This computer's workspace, loaded where the platform has This computer. The app's frame
 * renders here, at one place for the page's life: while the workspace's code loads, with what the
 * app shows while This computer's host starts (its pages in the rail, the engine's starting line
 * in place of its parts); then with the workspace's own parts. Code that did not load says so in
 * their place, with Reload, and New task still takes a runner task. Any other failure is not this
 * loader's to catch.
 */
export function LocalWorkspaceLoader({ children, ...props }: LocalWorkspaceProps) {
  const [store] = useState(workspaceStore);
  const given = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [failure, setFailure] = useState<LocalWorkspaceLoadError>();
  // Designs asked for before the workspace arrived opens as soon as it does, the one way it opens.
  const designsRequested = useRef(false);
  const takeDesignsRequest = useCallback(() => {
    const requested = designsRequested.current;
    designsRequested.current = false;
    return requested;
  }, []);
  const { navigation } = props;
  const standIn = (cover: EngineView, loading: boolean, newTaskWait: string): LocalParts => ({
    tasks: NO_TASKS,
    loading,
    refresh: async () => undefined,
    engine: cover,
    newTaskWait,
    repositoryOptions: [],
    rail: {
      showDesigns: () => {
        designsRequested.current = true;
        navigation.showView('designs');
      }
    },
    page: () => null,
    chats: { find: () => undefined, begin: () => undefined },
    railNotice: null,
    overlays: null,
    modalOpen: false,
    busy: false
  });
  const parts = given?.parts ?? (failure
    ? standIn(loadFailed(failure), false, LOAD_FAILED)
    : standIn(props.local.engine
      ? engineView({ state: 'starting' }, { engine: props.local.engine })
      // Development has no engine to wait for: its page waits as a task's does.
      : { content: <div aria-busy="true" />, mixed: { status: '' } }, true, 'This computer is starting'));
  return (
    <>
      {failure ? null : (
        <LoadBoundary onFailed={setFailure}>
          <Suspense fallback={null}>
            <LocalWorkspaceRoot {...props} publish={store.set} takeDesignsRequest={takeDesignsRequest} />
          </Suspense>
        </LoadBoundary>
      )}
      <LocalWorkspaceContext.Provider value={given?.workspace}>
        {children(parts)}
      </LocalWorkspaceContext.Provider>
    </>
  );
}

const NO_TASKS: LocalParts['tasks'] = [];

const LOAD_FAILED = 'Task Monki could not load on this computer';

/** Its code did not load: said as a stopped state is, with Reload as the step. */
function loadFailed(error: LocalWorkspaceLoadError): EngineView {
  const reload = (className: string) => <button type="button" className={className} onClick={() => window.location.reload()}>Reload</button>;
  return {
    content: <StoppedBlock title={LOAD_FAILED} step={reload('primary-button')} details={error.message} />,
    mixed: { notice: <StoppedNotice title={LOAD_FAILED} step={reload('ghost-button button--sm')} details={error.message} /> }
  };
}

/** Catches the workspace's code not loading, and nothing else: the app's own errors go on up. */
class LoadBoundary extends Component<{ onFailed(error: LocalWorkspaceLoadError): void; children: ReactNode }, { error?: unknown }> {
  override state: { error?: unknown } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch(error: unknown) {
    if (error instanceof LocalWorkspaceLoadError) this.props.onFailed(error);
  }

  override render() {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    if (!(error instanceof LocalWorkspaceLoadError)) throw error;
    return null;
  }
}
