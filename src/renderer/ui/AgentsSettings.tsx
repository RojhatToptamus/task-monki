import { hostWords, type HostFacts } from '../api/hostClient';
import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { agentOptionValues, MAX_CONCURRENT_AGENTS, type AgentOption } from '../../shared/agent';
import { systemConnectionId, type ConnectionSummary, type OwnLogin } from '../../shared/connections';
import type { AgentRuntimeState, TaskManagerAppSettings, UpdateAppSettingsRequest } from '../../shared/contracts';
import type { ConnectionOperations, ConnectionsStore } from '../api/connections';
import type { DownloadsStore } from '../api/downloads';
import type { ConnectionKeys } from '../api/platform/platform';
import type { ProgramDownload } from '../../shared/programs';
import { agentSourceState, type AgentSourceState } from '../model/agentSourceState';
import {
  chosenSource,
  NO_ACTIVE_SOURCES,
  sourceOptions,
  type ActiveConnections,
  type DeclaredAgent
} from '../model/connections';
import { runtimeReadinessView } from '../model/runtimeReadiness';
import { agentMark, ConfirmStep, SourceArea, SourceWays, type Confirmation, type OpenRow, type SourceSteps } from './AgentRow';
import { ExecutableSetting } from './ExecutableSetting';
import { SettingsList, SettingsSkeleton, settingTone } from './settingsList';
import { IconButton } from '../parts/IconButton';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { TeamConnectionsSection, type TeamConnections } from './TeamConnections';
import { useConnections } from './useConnections';
import { failureMessage } from '../model/failureMessage';
import { Select } from '../parts/Select';
import { Switch } from '../parts/Switch';
import { Notice } from '../parts/Notice';
import { State } from '../parts/State';
import { Code } from '../parts/Code';
import { FactLine, Line } from '../parts/Line';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { Disclosure } from '../parts/Disclosure';

/** This computer's part of Settings › Agents, where the platform has This computer. */
export interface ThisComputerAgents {
  facts: HostFacts;
  store: ConnectionsStore;
  ops: ConnectionOperations;
  downloads: DownloadsStore;
  /** Makes a source its agent's active source: each task's next turn runs on it. */
  onChooseSource(runtimeId: string, connectionId: string): Promise<void>;
  /** The desktop's key entry; without it, a key shows its state and takes no key. */
  keys?: ConnectionKeys;
  /** Shown in place of its cards while its engine is not ready. */
  cover?: ReactNode;
  /** Its agents, in the registry's order, each declaring its ways and options. */
  runtimes: readonly AgentRuntimeState[];
  runtimesLoading: boolean;
  settings: TaskManagerAppSettings;
  onSetAppSettings(input: UpdateAppSettingsRequest): void | Promise<unknown>;
  /** Reads the runtimes again. */
  onRecheck(): Promise<void>;
}

/**
 * Settings › Agents: one list per place, This computer's then each runner's, one row
 * per agent: its mark, its name, and what it runs on at the right. A row opens in place to its ways
 * of connecting as one segmented choice and the chosen source's one step, and on This
 * computer its switch and its Options at its foot. The browser has no This computer and asks it nothing.
 */
export function AgentsSettings({ local, team }: {
  local?: ThisComputerAgents;
  /** The runners of the person's team; undefined while not signed in to one. */
  team?: TeamConnections;
}) {
  const recheck = useAction();
  const rows = useOpenRow();
  return (
    // Recheck reads the runtimes again and checks every connection, as after installing a CLI.
    <Section title="Agents" steps={local && !local.cover ? (
      <IconButton icon="again" label="Recheck" busy={recheck.state().busy} onPress={() => void recheck.run(() => Promise.all([local.onRecheck(), local.store.refresh({ check: true })]))} />
    ) : undefined}>
      <ActionError error={recheck.error} />
      {local ? <Section title={local.facts.name}><AgentRows local={local} rows={rows} /></Section> : null}
      {local && !local.cover ? <ChatSettings local={local} /> : null}
      {team ? <TeamConnectionsSection team={team} alone={!local} rows={rows} /> : null}
    </Section>
  );
}

/** How many agents work at once, what they may do in each other's chats, and when the computer says something. */
function ChatSettings({ local: { facts, settings, onSetAppSettings } }: { local: ThisComputerAgents }) {
  return (
    <Section title="Chats">
      <SettingsList>
        <Row name="Agents at once" note="One more waits until another is done." steps={(
          <Select label="Agents at once" value={String(settings.concurrentAgents)} onChange={(count) => void onSetAppSettings({ concurrentAgents: Number(count) })}
            options={Array.from({ length: MAX_CONCURRENT_AGENTS }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))} />
        )} />
        {facts.server ? null : (
          <Row name="Stay awake while agents work" note="Closing the lid can still put a laptop to sleep."
            steps={<Switch label="Stay awake while agents work" checked={settings.keepAwake !== false} onChange={(keepAwake) => void onSetAppSettings({ keepAwake })} />} />
        )}
        <Row name="Agents use other chats" note="An agent can read and ask the other chats of its project. What it writes there waits for your yes."
          steps={<Switch label="Agents use other chats" checked={settings.agentsUseChats} onChange={(agentsUseChats) => void onSetAppSettings({ agentsUseChats })} />} />
        <Row name="Notifications" note="When an agent needs you or is done, and you look elsewhere."
          steps={<Switch label="Notifications" checked={settings.chatNotifications} onChange={(chatNotifications) => void onSetAppSettings({ chatNotifications })} />} />
      </SettingsList>
    </Section>
  );
}

/** One row of a list open at a time, `first` as it opens. */
export function useOpenRow(first?: string): OpenRow {
  const [open, setOpen] = useState(first);
  return { open, toggle: (id) => setOpen((shown) => (shown === id ? undefined : id)) };
}

/** An agent's row on This computer, by its runtime. */
export function agentRowId(runtimeId: string): string {
  return `local:${runtimeId}`;
}

/** This computer's agents, one row each, wherever a person connects one: Settings › Agents, first launch, and the dialog that New task and a task open. */
export function AgentRows({ local, rows }: { local: ThisComputerAgents; rows: OpenRow }) {
  const { store, keys, runtimes } = local;
  // The connections and each agent's active source, as one reading the host's `connection.updated` refreshes.
  const { connections, active = NO_ACTIVE_SOURCES, error: readError } = useConnections(local.cover ? undefined : store, false);
  const downloads = useSyncExternalStore(local.downloads.subscribe, local.downloads.state);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<Confirmation>();
  // Where main keeps no key in an OS keychain (Linux's `basic_text`), no key is taken.
  const [keychain, setKeychain] = useState<boolean>();
  // A connection is checked against its runtime when the page opens: nothing polls.
  useEffect(() => {
    if (!local.cover) void store.refresh({ check: true });
  }, [store, local.cover]);
  useEffect(() => {
    let current = true;
    if (keys) void keys.available().then((available) => { if (current) setKeychain(available); }, () => { if (current) setKeychain(false); });
    return () => {
      current = false;
    };
  }, [keys]);
  const body = local.cover ?? (!connections || (runtimes.length === 0 && local.runtimesLoading)
    ? readError ? <Notice>{readError}</Notice> : <SettingsSkeleton />
    : (
      <SettingsList>
        {runtimes.map((runtime) => (
          <LocalAgentRow key={runtime.preflight.runtime.id} runtime={runtime} download={downloads[runtime.preflight.runtime.id]} connections={connections} active={active} local={local}
            {...(keys && keychain ? { keys } : {})} keepsNoKey={keychain === false} rows={rows} onConfirm={setConfirm} onError={setError} />
        ))}
      </SettingsList>
    ));
  return <>
    {body}
    <Notice>{error}</Notice>
    <ConfirmStep confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}

/** Why a named executable runs no way, from what its own login found of it. */
function customExecutableWords(own: OwnLogin | undefined): string | undefined {
  switch (own?.reason) {
    case 'NOT_FOUND': return 'Custom executable not found';
    case 'TOO_NEW': return 'Custom executable is newer than Task Monki supports';
    case 'TOO_OLD': return own.version && own.oldest ? `Custom executable is ${own.version}, needs ${own.oldest} or newer` : 'Custom executable is older than Task Monki supports';
    case 'FAILED': return 'Custom executable could not run';
    default: return undefined;
  }
}

/**
 * One agent on This computer. Open, its ways and the chosen source's step, then its switch and its
 * Options. Choosing makes the source the agent's active one at once. Its own login is a way
 * only where one is found that can run; one not found where Task Monki looks, where nothing else of
 * the agent can run, says so.
 */
function LocalAgentRow({ runtime, download, connections, active: kept, local, keys, keepsNoKey, rows, onConfirm, onError }: {
  runtime: AgentRuntimeState;
  download?: ProgramDownload | undefined;
  connections: readonly ConnectionSummary[];
  active: ActiveConnections;
  local: ThisComputerAgents;
  keys?: ConnectionKeys;
  /** It was asked, and there is no keychain. */
  keepsNoKey: boolean;
  rows: OpenRow;
  onConfirm(confirmation: Confirmation): void;
  onError(message: string | undefined): void;
}) {
  const heldId = useId();
  const agent = runtime.preflight.runtime;
  const executable = local.settings.runtimeExecutablePaths[agent.id] ?? null;
  const on = !local.settings.disabledRuntimeIds.includes(agent.id);
  // The choice and the switch show at once; the host's answer follows.
  const [choosing, setChoosing] = useState<string>();
  const [switching, setSwitching] = useState(false);
  const active = choosing ? { ...kept, [agent.id]: choosing } : kept;
  const mine = connections.filter((connection) => connection.runtimeId === agent.id);
  const system = connections.find((connection) => connection.id === systemConnectionId(agent.id));
  const own = system?.own;
  // Where nothing is chosen or connected, the first way stands ready with its step. The sign-in or the
  // key makes it the agent's source, and until then the row says that nothing is connected.
  const source = chosenSource(mine, active, agent.id);
  const chosen = source ?? sourceOptions(mine, agent)[0];
  // Until its program was asked, nobody knows whether the person is signed in there, so nothing is offered in its place.
  const looking = !source && system?.unread === true;
  const untouched = !source && chosen?.kind !== 'system' && chosen?.state === 'disconnected';
  // Its own login is a way only where one was found (or it is the source already); one found that
  // cannot run is offered disabled, with why under the ways.
  const options = sourceOptions(mine, agent).filter((connection) => connection.kind !== 'system' || connection.id === chosen?.id || connection.own?.reason !== 'NOT_FOUND');
  const ownHeld = own?.reason === 'FAILED' ? 'Could not run' : undefined;
  const heldOwn = ownHeld && options.some((connection) => connection.kind === 'system') ? [...(own?.version ? [`${agent.displayName} ${own.version}`] : []), ownHeld] : undefined;
  // An agent not found where Task Monki looks, with nothing to download in its place; one downloaded that fails is found.
  const missing = !executable && !download && own?.reason === 'NOT_FOUND' && runtime.preflight.readiness.status === 'NOT_INSTALLED' && agent.ways.every((way) => way.way === 'OWN_LOGIN');
  // Turning off an agent at work is refused: before the click, with its reason beside the switch
  // (DESIGN.md 6.1), while a turn runs or waits for its recovery, as the core refuses it.
  const running = mine.reduce((count, connection) => count + connection.runningTurns, 0);
  const recovering = mine.reduce((count, connection) => count + (connection.recoveringTurns ?? 0), 0);
  const held = running > 0 ? (running === 1 ? '1 turn running' : `${running} turns running`) : recovering > 0 ? 'Recovery required' : undefined;
  const readiness = runtime.preflight.readiness;
  const sandbox = readiness.diagnostics.find((diagnostic) => diagnostic.code === 'SANDBOX_BLOCKED');
  // A provider-inert profile runs no agent, and a named executable that cannot run blocks every way.
  const blocked = readiness.status === 'DISABLED' ? readiness.detail : executable ? customExecutableWords(own) : undefined;
  // Why the person's own does not run, beside the download that replaces it.
  const replaced = download ? readiness.diagnostics.find((diagnostic) => diagnostic.code === 'RUNTIME_REPLACED') : undefined;
  const state: AgentSourceState = !on ? { text: 'Off' } : missing ? { text: 'Not found' }
    : blocked ? { text: blocked, tone: 'blocked' } : looking ? { text: 'Looking…' }
      : agentSourceState(untouched ? undefined : chosen, agent, download);
  const choose = async (connection: ConnectionSummary) => {
    if (connection.id === chosen?.id) return;
    setChoosing(connection.id);
    onError(undefined);
    try {
      await local.onChooseSource(agent.id, connection.id);
    } catch (caught) {
      onError(failureMessage(caught, 'That did not work.'));
    } finally {
      setChoosing(undefined);
    }
  };
  const turn = async (enabled: boolean) => {
    const disabled = local.settings.disabledRuntimeIds;
    setSwitching(true);
    try {
      await local.onSetAppSettings({
        disabledRuntimeIds: enabled ? disabled.filter((id) => id !== agent.id) : [...new Set([...disabled, agent.id])]
      });
    } finally {
      setSwitching(false);
    }
  };
  const { ops, store, downloads } = local;
  // This computer's host signs in and out, and main opens the sign-in page; a key goes to main's
  // keychain, never to a host operation.
  const steps: SourceSteps = {
    take: (connection, replacing) => store.take(connection, replacing),
    disconnect: (connectionId) => ops.disconnectConnection({ connectionId }),
    forget: { run: (connectionId) => ops.forgetConnection({ connectionId }), body: `What it keeps on ${hostWords(local.facts)} is removed.` },
    download: { start: () => downloads.start(agent.id), cancel: () => downloads.cancel(agent.id) },
    signIn: {
      start: (connectionId, method) => ops.startConnectionSignIn({ connectionId, method }),
      submitCode: (_connectionId, signInId, code) => ops.submitConnectionCode({ signInId, code }),
      cancel: (signInId) => ops.cancelConnectionSignIn({ signInId })
    },
    ...(keys ? { saveKey: async (connectionId: string, key: string) => { await keys.save({ connectionId, key }); } } : {}),
    ...(keepsNoKey ? { keepsNoKey } : {})
  };
  const ways = options.length < 2 ? undefined : <SourceWays agent={agent} options={options} chosenId={chosen?.id} onChoose={(connection) => void choose(connection)}
    {...(heldOwn ? { held: { connectionId: systemConnectionId(agent.id), reason: heldOwn.join(' ') } } : {})} />;
  const id = agentRowId(agent.id);
  return (
    <Row group={agent.displayName} sign={agentMark(agent)} name={agent.displayName} note={<State tone={settingTone(state.tone)}>{state.text}</State>} opens={rows.open === id} onPress={() => rows.toggle(id)}>
      {on && !missing && !blocked && replaced ? <Text block role="note" tone="waiting">{replaced.message}</Text> : null}
      {on && !missing && !blocked && !looking && chosen
        ? <SourceArea key={chosen.id} agent={agent} connection={chosen} download={download} steps={steps} lead={ways} onConfirm={onConfirm} />
        : null}
      {on && !missing && !blocked && heldOwn ? <Text block role="note"><FactLine facts={heldOwn} /></Text> : null}
      {on && !missing && !blocked && !looking && (chosen?.state !== 'connected' || download) ? <Text block role="note">You use your own account, under the provider's terms.</Text> : null}
      {on && sandbox ? (
        <Stack gap="items">
          <Text block role="note" tone="waiting">{sandbox.message}</Text>
          {sandbox.detail ? <Code copies={sandbox.detail}>{sandbox.detail}</Code> : null}
        </Stack>
      ) : null}
      <Line end={<>
        {held ? <State id={heldId}>{held}</State> : null}
        <Switch label={agent.displayName} checked={on} disabled={switching || Boolean(held)} {...(held ? { describedBy: heldId } : {})}
          onChange={(enabled) => void turn(enabled)} />
      </>}>{on ? <AgentOptions runtime={runtime} agent={agent} executable={executable} open={Boolean(executable && blocked)} local={local} /> : null}</Line>
    </Row>
  );
}

/**
 * Options, a disclosure at an open row's foot: the agent's executable and the options
 * its adapter declares, each applied on change. A restart an option waits for is said at its foot.
 */
function AgentOptions({ runtime, agent, executable, open, local }: {
  runtime: AgentRuntimeState;
  agent: DeclaredAgent;
  executable: string | null;
  open: boolean;
  local: ThisComputerAgents;
}) {
  const declared = runtime.preflight.runtime.options ?? [];
  const values = agentOptionValues(runtime.preflight.runtime, local.settings.runtimeOptions[agent.id]);
  const restart = runtimeReadinessView(runtime).warnings.find((warning) => warning.code === 'RUNTIME_RESTART_REQUIRED');
  const set = (option: AgentOption, value: string) => local.onSetAppSettings({ runtimeOptions: { [agent.id]: { [option.id]: value } } });
  const heldId = useId();
  return (
    <Disclosure open={open} label="Options" end={executable ? 'Custom executable' : null}>
      <List label="Options">
        <ExecutableSetting title="Executable" label={`${agent.displayName} executable`} value={executable}
          onSetPath={(path) => void local.onSetAppSettings({ runtimeExecutablePaths: { [agent.id]: path } })} />
        {declared.map((option) => {
          // Under the browser development boundary, an option it does not allow keeps its default, with why (DESIGN.md 6.1).
          const held = option.browserDev ? undefined : runtime.optionsHeld;
          const reasonId = `${heldId}-${option.id}`;
          return (
            <Row key={option.id} name={option.label} note={held ? <Text role="note" id={reasonId}>{held}</Text> : option.description} steps={option.type === 'switch'
              ? <Switch label={option.label} checked={values[option.id] === 'on'} disabled={Boolean(held)} {...(held ? { describedBy: reasonId } : {})}
                onChange={(checked) => void set(option, checked ? 'on' : 'off')} />
              : (
                <Select label={option.label} value={values[option.id] ?? ''} options={option.choices ?? []} disabled={Boolean(held)}
                  {...(held ? { describedBy: reasonId } : {})} onChange={(value) => void set(option, value)} />
              )} />
          );
        })}
      </List>
      {restart ? <Line live><Text role="note" tone="waiting">{restart.message}</Text></Line> : null}
    </Disclosure>
  );
}
