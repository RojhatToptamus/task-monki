import { useHost } from '../hostContext';
import {
  MoreHorizontal,
  KeyRound,
  LockKeyhole,
  Search
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RendererOperations } from '../../../shared/host/operations';
import { PreviewSecretDialog } from './PreviewSecretDialog';
import { PreviewDialog, message } from './previewPresentation';
import { DisclosureChevron } from '../DisclosureChevron';
import { SettingsPane } from '../SettingsPane';
import { ActionMenu } from '../ActionMenu';
import { Presence } from '../presence';
import { ActionButton, ActionError, useAction } from '../useAction';

type VaultStatus = Awaited<ReturnType<RendererOperations['getPreviewSecretsStatus']>>;
type SecretPage = Awaited<ReturnType<RendererOperations['listPreviewSecrets']>>;

export function PreviewSecretsSettings() {
  const host = useHost();
  // The keystore is This computer's alone: absent on the development host.
  const api = host.previewSecrets ? host.ops : undefined;
  const [status, setStatus] = useState<VaultStatus>();
  const [page, setPage] = useState<SecretPage>({ ids: [], usage: {} });
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<Array<string | undefined>>([
    undefined
  ]);
  const after = cursors.at(-1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  // Why the storage could not be read; a step's own failure is the step's.
  const [error, setError] = useState<string>();
  const action = useAction<'lock' | 'remember' | 'forget' | 'delete'>();
  const busy = Boolean(action.running);
  const [editing, setEditing] = useState<{ id: string; create: boolean }>();
  const [removing, setRemoving] = useState<string>();
  const [unlocking, setUnlocking] = useState(false);
  const primaryAction = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    async function read() {
      if (!api) return;
      try {
        const next = await api.getPreviewSecretsStatus();
        const result =
          next.state === 'unlocked'
            ? await api.listPreviewSecrets({ query: search, after })
            : { ids: [], usage: {} };
        if (!disposed) {
          setStatus(next);
          setPage(result);
          setError(undefined);
        }
      } catch (cause) {
        if (!disposed) setError(message(cause));
      } finally {
        if (!disposed) setLoading(false);
      }
    }
    void read();
    return () => {
      disposed = true;
    };
  }, [api, search, after, refresh]);
  const run = (step: 'lock' | 'remember' | 'forget', work: () => Promise<unknown>) => action.run(async () => {
    await work();
    setRefresh((value) => value + 1);
  }, step);
  const closeRemoval = () => {
    setRemoving(undefined);
    action.clear();
  };
  return (
    <SettingsPane
      id="secrets"
      title="Secrets"
      action={
        status?.state === 'unlocked' ? (
          <div className="tm-application-preview__toolbar">
            <button
              ref={primaryAction}
              className="primary-button button--sm"
              disabled={busy}
              onClick={() => {
                setError(undefined);
                setEditing({ id: '', create: true });
              }}
            >
              New secret
            </button>
            <ActionMenu
              label="Secret storage actions"
              tooltip="More actions"
              trigger={<MoreHorizontal size={16} aria-hidden="true" />}
              items={[
                {
                  label: 'Lock storage',
                  disabled: busy,
                  onSelect: () => void run('lock', () => api!.lockPreviewSecrets())
                },
                ...(status.canRemember
                  ? [
                      {
                        label: 'Remember unlock',
                        disabled: busy,
                        onSelect: () => void run('remember', () => api!.rememberPreviewSecretsUnlock())
                      },
                      {
                        label: 'Forget automatic unlock',
                        disabled: busy,
                        onSelect: () => void run('forget', () => api!.forgetPreviewSecretsUnlock())
                      }
                    ]
                  : [])
              ]}
            />
          </div>
        ) : undefined
      }
    >
      {!api ? (
        <p className="tm-settings__empty">Secret management is available in the desktop app.</p>
      ) : !status ? (
        <p className="tm-settings__empty" role="status">Loading secret storage…</p>
      ) : status.state !== 'unlocked' ? (
        <div className="tm-settings__list">
          <div className="tm-application-secrets__empty">
            <LockKeyhole size={18} aria-hidden="true" />
            <p role="status">
              {status.warning ?? (status.state === 'new'
                ? 'Store secrets once and use their references in your previews.'
                : 'Unlock storage to manage your secret references.')}
            </p>
            <button
              ref={primaryAction}
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setError(undefined);
                setUnlocking(true);
              }}
            >
              {status.state === 'new' ? 'Set up secrets' : 'Unlock'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <form
            className="tm-application-secrets__search"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              setCursors([undefined]);
              setSearch(query);
            }}
          >
            <label className="field field--search">
              <Search size={16} aria-hidden="true" />
              <input
                aria-label="Search secret references"
                type="search"
                placeholder="Search references"
                value={query}
                maxLength={128}
                onChange={(event) => {
                  setQuery(event.target.value);
                  if (!event.target.value) {
                    setCursors([undefined]);
                    setSearch('');
                  }
                }}
              />
            </label>
            <button className="outline-button button--sm" disabled={busy || loading}>
              Search
            </button>
            <span className="tm-application-preview__muted" role="status">
              {loading ? 'Loading…' : `${page.ids.length} shown`}
            </span>
          </form>
          <div className="tm-settings__list" aria-busy={loading}>
            {page.ids.length ? (
              page.ids.map((id) => (
                <div
                  className="tm-settings__row tm-application-secrets__row"
                  key={id}
                >
                  <KeyRound size={16} aria-hidden="true" />
                  <div className="tm-application-secrets__identity">
                    <code title={id}>{id}</code>
                    {page.usage[id]?.length ? (
                      <details>
                        <summary>
                          <DisclosureChevron />
                          Used in {page.usage[id].length} source{' '}
                          {page.usage[id].length === 1 ? 'folder' : 'folders'}
                        </summary>
                        {page.usage[id].map((source) => (
                          <p key={source}>
                            <code>{source}</code>
                          </p>
                        ))}
                      </details>
                    ) : null}
                  </div>
                  <button
                    className="outline-button button--sm"
                    disabled={busy}
                    onClick={() => {
                      setError(undefined);
                      setEditing({ id, create: false });
                    }}
                  >
                    Edit
                  </button>
                  <ActionMenu
                    label={`Actions for ${id}`}
                    tooltip="More actions"
                    trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                    items={[
                      {
                        label: 'Delete secret…',
                        danger: true,
                        disabled: busy,
                        onSelect: () => {
                          setError(undefined);
                          setRemoving(id);
                        }
                      }
                    ]}
                  />
                </div>
              ))
            ) : (
              <div className="tm-settings__empty">
                {search ? 'No matching secrets' : 'No secrets'}
              </div>
            )}
          </div>
          <div className="tm-application-preview__toolbar">
            {cursors.length > 1 ? (
              <button
                className="outline-button"
                disabled={busy || loading}
                onClick={() => setCursors((value) => value.slice(0, -1))}
              >
                Previous references
              </button>
            ) : null}
            {page.next ? (
              <button
                className="outline-button"
                disabled={busy || loading}
                onClick={() => setCursors((value) => [...value, page.next])}
              >
                Next references
              </button>
            ) : null}
          </div>
        </>
      )}
      {status?.state === 'unlocked' && status.warning ? (
        <p role="status" className="form-warning">
          {status.warning}
        </p>
      ) : null}
      {removing ? null : <ActionError error={action.error} />}
      {error && !unlocking && !editing && !removing ? (
        <p role="alert" className="tm-application-preview__error">
          {error}{' '}
          <button
            className="ghost-button"
            disabled={busy || loading}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Retry
          </button>
        </p>
      ) : null}
      <Presence>{(unlocking || editing) && api ? <PreviewSecretDialog
        inPreview={false}
        fallbackReturnFocusRef={primaryAction}
        references={unlocking ? [] : editing?.create ? undefined : [editing!.id]}
        onClose={() => { setUnlocking(false); setEditing(undefined); }}
        onSaved={async () => { setStatus(await api.getPreviewSecretsStatus()); setUnlocking(false); setEditing(undefined); setRefresh(value => value + 1); }}
      /> : null}</Presence>
      <Presence>{removing && api ? (
        <PreviewDialog
          fallbackReturnFocusRef={primaryAction}
          size="compact"
          title="Delete secret?"
          busy={busy}
          onClose={closeRemoval}
          footer={
            <>
              <button
                className="outline-button"
                disabled={busy}
                onClick={closeRemoval}
              >
                Cancel
              </button>
              <ActionButton action={action} step="delete" className="danger-button" label="Delete secret"
                onRun={async () => {
                  await api.removePreviewSecret({ id: removing });
                  setRemoving(undefined);
                  setRefresh((value) => value + 1);
                }} />
            </>
          }
        >
          <p>
            Delete <code>{removing}</code>? Previews that use it will need a
            value before their next start. Running processes keep their existing
            environment.
          </p>
          <ActionError error={action.error} />
        </PreviewDialog>
      ) : null}</Presence>
    </SettingsPane>
  );
}
