import { useHost } from '../hostContext';
import { hostWords } from '../../api/hostClient';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../parts/Button';
import type { RendererOperations } from '../../../shared/host/operations';
import { PreviewSecretDialog } from './PreviewSecretDialog';
import { ConfirmDialog } from '../../parts/Dialog';
import { message } from './previewPresentation';
import { useKept } from '../kept';
import { Menu } from '../../parts/Menu';
import { Presence } from '../../parts/presence';
import { ActionError } from '../../parts/Notice';
import { useAction } from '../../parts/useAction';
import { SearchField } from '../../parts/SearchField';
import { Notice } from '../../parts/Notice';
import { Empty } from '../../parts/Empty';
import { Disclosure } from '../../parts/Disclosure';
import { Card } from '../../parts/Card';
import { Line } from '../../parts/Line';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Text } from '../../parts/Text';
import { SettingsList, SettingsSkeleton } from '../settingsList';

type VaultStatus = Awaited<ReturnType<RendererOperations['getPreviewSecretsStatus']>>;
type SecretPage = Awaited<ReturnType<RendererOperations['listPreviewSecrets']>>;

const NO_SECRETS: SecretPage = { ids: [], usage: {} };

export function PreviewSecretsSettings() {
  const host = useHost();
  // The keystore is This computer's alone: absent on the development host.
  const api = host.previewSecrets ? host.ops : undefined;
  const [read, setRead] = useKept<{ status: VaultStatus; page: SecretPage }>(host, 'secrets');
  const status = read?.status;
  const page = read?.page ?? NO_SECRETS;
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
          setRead({ status: next, page: result });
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
  }, [api, search, after, refresh, setRead]);
  const run = (step: 'lock' | 'remember' | 'forget', work: () => Promise<unknown>) => action.run(async () => {
    await work();
    setRefresh((value) => value + 1);
  }, step);
  const closeRemoval = () => {
    setRemoving(undefined);
    action.clear();
  };
  return (
    <Section
      title="Secrets"
      steps={
        status?.state === 'unlocked' ? (
          <>
            <Button ref={primaryAction} look="main" disabled={busy} onPress={() => {
                setError(undefined);
                setEditing({ id: '', create: true });
              }}>New secret</Button>
            <Menu
              label="Secrets options"
              tooltip="More actions"
              items={[
                {
                  label: 'Lock',
                  disabled: busy,
                  onSelect: () => void run('lock', () => api!.lockPreviewSecrets())
                },
                ...(status.canRemember
                  ? [
                      {
                        label: 'Unlock automatically',
                        disabled: busy,
                        onSelect: () => void run('remember', () => api!.rememberPreviewSecretsUnlock())
                      },
                      {
                        label: 'Always ask for the password',
                        disabled: busy,
                        onSelect: () => void run('forget', () => api!.forgetPreviewSecretsUnlock())
                      }
                    ]
                  : [])
              ]}
            />
          </>
        ) : undefined
      }
    >
      {!api ? (
        <Empty>Secrets open only in the desktop app.</Empty>
      ) : !status ? (
        <SettingsSkeleton />
      ) : status.state !== 'unlocked' ? (
        <Card label="Secrets" note={status.warning ?? (status.state === 'new' ? `Keys and passwords for your previews, encrypted on ${hostWords(host.facts)}.` : 'Your secrets are locked.')}
          steps={(
            <Button ref={primaryAction} look="main" disabled={busy} onPress={() => {
              setError(undefined);
              setUnlocking(true);
            }}>{status.state === 'new' ? 'Set up secrets' : 'Unlock'}</Button>
          )} />
      ) : (
        <>
          <Line label="Search secrets" onSubmit={() => {
            setCursors([undefined]);
            setSearch(query);
          }} end={<Text role="note">{`${page.ids.length} shown`}</Text>}>
            <SearchField label="Search secrets" value={query} onChange={(next) => {
              setQuery(next);
              if (!next) {
                setCursors([undefined]);
                setSearch('');
              }
            }} />
            <Button submits disabled={busy || loading}>Search</Button>
          </Line>
          {page.ids.length ? (
            <SettingsList>
              {page.ids.map((id) => (
                <Row key={id} code name={id} steps={<>
                  <Button disabled={busy} onPress={() => {
                    setError(undefined);
                    setEditing({ id, create: false });
                  }}>Edit</Button>
                  <Menu
                    label={`Actions for ${id}`}
                    tooltip="More actions"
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
                </>}>
                  {page.usage[id]?.length ? (
                    <Disclosure label={`Used in ${page.usage[id].length} source ${page.usage[id].length === 1 ? 'folder' : 'folders'}`}>
                      {page.usage[id].map((source) => <Text key={source} block role="code" tone="quiet">{source}</Text>)}
                    </Disclosure>
                  ) : null}
                </Row>
              ))}
            </SettingsList>
          ) : <Empty>{search ? 'No matching secrets' : 'No secrets'}</Empty>}
          {cursors.length > 1 || page.next ? (
            <Line>
              {cursors.length > 1 ? <Button disabled={busy || loading} onPress={() => setCursors((value) => value.slice(0, -1))}>Previous</Button> : null}
              {page.next ? <Button disabled={busy || loading} onPress={() => setCursors((value) => [...value, page.next])}>Next</Button> : null}
            </Line>
          ) : null}
        </>
      )}
      <Notice tone="waiting">{status?.state === 'unlocked' ? status.warning : null}</Notice>
      {removing ? null : <ActionError error={action.error} />}
      {error && !unlocking && !editing && !removing ? (
        <Notice action={<Button disabled={busy || loading} onPress={() => setRefresh((value) => value + 1)}>Retry</Button>}>{error}</Notice>
      ) : null}
      <Presence>{(unlocking || editing) && api ? <PreviewSecretDialog
        inPreview={false}
        fallbackReturnFocusRef={primaryAction}
        references={unlocking ? [] : editing?.create ? undefined : [editing!.id]}
        onClose={() => { setUnlocking(false); setEditing(undefined); }}
        onSaved={async () => { setRead({ status: await api.getPreviewSecretsStatus(), page }); setUnlocking(false); setEditing(undefined); setRefresh(value => value + 1); }}
      /> : null}</Presence>
      <Presence>{removing && api ? (
        <ConfirmDialog title="Delete secret?" confirmLabel="Delete secret" busyLabel="Deleting…" action={action} fallbackReturnFocusRef={primaryAction}
          body={<>Previews that use <Text role="code">{removing}</Text> need a new value before they start again. Running ones keep it until they stop.</>}
          onCancel={closeRemoval}
          onConfirm={async () => {
            await api.removePreviewSecret({ id: removing });
            setRemoving(undefined);
            setRefresh((value) => value + 1);
          }} />
      ) : null}</Presence>
    </Section>
  );
}
