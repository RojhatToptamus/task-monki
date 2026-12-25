import { Pending } from './pending';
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
import { AgentName, ConfirmStep, SourceArea, SourceWays, type Confirmation, type OpenRow, type SourceSteps } from './AgentRow';
import { CopyIconButton } from './CopyIconButton';
import { DisclosureChevron } from './DisclosureChevron';
import { ExecutableSetting } from './ExecutableSetting';
import { FactLine } from './FactLine';
import { SettingsDisclosureRow, SettingsPane, SettingsRow, SettingsSubsection, SettingsSwitch } from './SettingsPane';
import { ActionButton, ActionError, useAction } from './useAction';
import { TeamConnectionsSection, type TeamConnections } from './TeamConnections';
import { useConnections } from './useConnections';
import { failureMessage } from './ErrorDetail';

/** This computer's part of Settings › Agents, where the platform has This computer. */
export interface ThisComputerAgents {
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
    <SettingsPane id="agents" title="Agents" action={local && !local.cover ? (
      // Recheck reads the runtimes again and checks every connection, as after installing a CLI.
      <ActionButton action={recheck} className="outline-button button--sm" label="Recheck" busyLabel="Checking…"
        onRun={() => Promise.all([local.onRecheck(), local.store.refresh({ check: true })])} />
    ) : undefined}>
      <ActionError error={recheck.error} />
      {local ? <SettingsSubsection title="This computer"><AgentRows local={local} rows={rows} /></SettingsSubsection> : null}
      {local && !local.cover ? <ChatSettings local={local} /> : null}
      {team ? <TeamConnectionsSection team={team} alone={!local} rows={rows} /> : null}
    </SettingsPane>
  );
}

/** How many agents work at once, what they may do in each other's chats, and when the computer says something. */
function ChatSettings({ local: { settings, onSetAppSettings } }: { local: ThisComputerAgents }) {
  return (
    <SettingsSubsection title="Chats">
      <div className="tm-settings__list">
        <SettingsRow label="Agents at once" description="One more waits until another is done.">
          <select className="tm-settings__select tm-settings__select--compact" aria-label="Agents at once" value={settings.concurrentAgents}
            onChange={(event) => void onSetAppSettings({ concurrentAgents: Number(event.target.value) })}>
            {Array.from({ length: MAX_CONCURRENT_AGENTS }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
          </select>
        </SettingsRow>
        <SettingsRow label="Agents use other chats" description="An agent can read and ask the other chats of its repository. What it writes there waits for your yes.">
          <SettingsSwitch label="Agents use other chats" checked={settings.agentsUseChats} onChange={(agentsUseChats) => void onSetAppSettings({ agentsUseChats })} />
        </SettingsRow>
        <SettingsRow label="Notifications" description="When an agent needs you or is done, and you look elsewhere.">
          <SettingsSwitch label="Notifications" checked={settings.chatNotifications} onChange={(chatNotifications) => void onSetAppSettings({ chatNotifications })} />
        </SettingsRow>
      </div>
    </SettingsSubsection>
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
    // A quick read shows nothing; a slow one says so after the pending delay (DESIGN.md 6.5).
    ? readError ? <p className="tm-settings__empty" role="alert">{readError}</p>
      : <Pending><p className="tm-settings__empty" role="status">Checking agents…</p></Pending>
    : (
      <div className="tm-settings__list">
        {runtimes.map((runtime) => (
          <LocalAgentRow key={runtime.preflight.runtime.id} runtime={runtime} download={downloads[runtime.preflight.runtime.id]} connections={connections} active={active} local={local}
            {...(keys && keychain ? { keys } : {})} rows={rows} onConfirm={setConfirm} onError={setError} />
        ))}
      </div>
    ));
  return <>
    {body}
    {error ? <p className="tm-error" role="alert">{error}</p> : null}
    <ConfirmStep confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}

/** Why a named executable runs no way, from what its own login found of it. */
function customExecutableWords(own: OwnLogin | undefined): string | undefined {
  switch (own?.reason) {
    case 'NOT_FOUND': return 'Custom executable not found';
    case 'TOO_NEW': return 'Custom executable is newer than Task Monki supports';
    case 'TOO_OLD': return 'Custom executable is older than Task Monki supports';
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
function LocalAgentRow({ runtime, download, connections, active: kept, local, keys, rows, onConfirm, onError }: {
  runtime: AgentRuntimeState;
  download?: ProgramDownload | undefined;
  connections: readonly ConnectionSummary[];
  active: ActiveConnections;
  local: ThisComputerAgents;
  keys?: ConnectionKeys;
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
  const own = connections.find((connection) => connection.id === systemConnectionId(agent.id))?.own;
  // Where nothing is chosen or connected, the first way stands ready with its step. The sign-in or the
  // key makes it the agent's source, and until then the row says that nothing is connected.
  const source = chosenSource(mine, active, agent.id);
  const chosen = source ?? sourceOptions(mine, agent)[0];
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
  // What it needs the person's word for comes before any of its sources: nothing of it starts until then.
  const consent = readiness.status === 'CONSENT_REQUIRED' ? agent.options?.find((option) => option.type === 'consent') : undefined;
  // Why the person's own does not run, beside the download that replaces it.
  const outdated = download ? readiness.diagnostics.find((diagnostic) => diagnostic.code === 'RUNTIME_TOO_OLD') : undefined;
  const state: AgentSourceState = !on ? { text: 'Off' } : missing ? { text: 'Not found' }
    : blocked ? { text: blocked, tone: 'blocked' } : consent ? { text: 'Waits for your consent', tone: 'waiting' }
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
    forget: { run: (connectionId) => ops.forgetConnection({ connectionId }), body: 'What it keeps on this computer is removed.' },
    download: { start: () => downloads.start(agent.id), cancel: () => downloads.cancel(agent.id) },
    signIn: {
      start: (connectionId, method) => ops.startConnectionSignIn({ connectionId, method }),
      submitCode: (_connectionId, signInId, code) => ops.submitConnectionCode({ signInId, code }),
      cancel: (signInId) => ops.cancelConnectionSignIn({ signInId })
    },
    ...(keys ? { saveKey: async (connectionId: string, key: string) => { await keys.save({ connectionId, key }); } } : {})
  };
  const ownReasonId = `${heldId}-own`;
  const ways = options.length < 2 ? undefined : <SourceWays agent={agent} options={options} chosenId={chosen?.id} onChoose={(connection) => void choose(connection)}
    {...(heldOwn ? { held: { connectionId: systemConnectionId(agent.id), reasonId: ownReasonId } } : {})} />;
  const id = agentRowId(agent.id);
  return (
    <SettingsDisclosureRow name={agent.displayName} label={<AgentName agent={agent} />} state={state.text} tone={state.tone} open={rows.open === id} onToggle={() => rows.toggle(id)}>
      {on && !missing && !blocked && outdated ? <p className="tm-settings__line tm-settings__line--waiting">{outdated.message}</p> : null}
      {on && !missing && !blocked && consent
        ? <ConsentStep option={consent} onAgree={async () => local.onSetAppSettings({ runtimeOptions: { [agent.id]: { [consent.id]: 'on' } } })} />
        : null}
      {on && !missing && !blocked && !consent && chosen
        ? <SourceArea key={chosen.id} agent={agent} connection={chosen} download={download} steps={steps} lead={ways} onConfirm={onConfirm} />
        : null}
      {on && !missing && !blocked && heldOwn ? <p id={ownReasonId} className="tm-settings__line"><FactLine facts={heldOwn} /></p> : null}
      {on && !missing && !blocked && (chosen?.state !== 'connected' || download) ? <p className="tm-settings__line">You use your own account, under the provider's terms.</p> : null}
      {on && sandbox ? (
        <div className="tm-settings__open-line">
          <p className="tm-settings__line tm-settings__line--waiting">{sandbox.message}{sandbox.detail ? <> <code>{sandbox.detail}</code></> : null}</p>
          {sandbox.detail ? <CopyIconButton value={sandbox.detail} label="Copy command" size={13} className="tm-iconbtn" /> : null}
        </div>
      ) : null}
      <div className="tm-settings__foot">
        {on ? <AgentOptions runtime={runtime} agent={agent} executable={executable} open={Boolean(executable && blocked)} local={local} /> : <span />}
        <div className="tm-settings__steps">
          {held ? <span id={heldId} className="tm-settings__state">{held}</span> : null}
          <SettingsSwitch label={agent.displayName} checked={on} disabled={switching || Boolean(held)} {...(held ? { describedBy: heldId } : {})}
            onChange={(enabled) => void turn(enabled)} />
        </div>
      </div>
    </SettingsDisclosureRow>
  );
}

/** What an agent needs the person's word for before it starts, in one sentence and one button. */
function ConsentStep({ option, onAgree }: { option: AgentOption; onAgree(): Promise<unknown> }) {
  const agree = useAction();
  const lineId = useId();
  return <>
    <div className="tm-settings__open-line">
      <p id={lineId} className="tm-settings__line tm-settings__line--waiting">{option.description}</p>
      <div className="tm-settings__steps">
        <ActionButton action={agree} className="primary-button" label={option.label} busyLabel="Saving…" aria-describedby={lineId} onRun={onAgree} />
      </div>
    </div>
    <ActionError error={agree.error} />
  </>;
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
  const declared = (runtime.preflight.runtime.options ?? []).filter((option) => option.type !== 'consent');
  const values = agentOptionValues(runtime.preflight.runtime, local.settings.runtimeOptions[agent.id]);
  const restart = runtimeReadinessView(runtime).warnings.find((warning) => warning.code === 'RUNTIME_RESTART_REQUIRED');
  const set = (option: AgentOption, value: string) => local.onSetAppSettings({ runtimeOptions: { [agent.id]: { [option.id]: value } } });
  const heldId = useId();
  return (
    <details className="tm-agent-options" open={open || undefined}>
      <summary>
        <span className="tm-disclosure__label"><DisclosureChevron /><span>Options</span></span>
        {executable ? <span>Custom executable</span> : null}
      </summary>
      <div className="tm-settings__list">
        <ExecutableSetting title="Executable" label={`${agent.displayName} executable`} value={executable}
          onSetPath={(path) => void local.onSetAppSettings({ runtimeExecutablePaths: { [agent.id]: path } })} />
        {declared.map((option) => {
          // Under the browser development boundary, an option it does not allow keeps its default, with why (DESIGN.md 6.1).
          const held = option.browserDev ? undefined : runtime.optionsHeld;
          const reasonId = `${heldId}-${option.id}`;
          const description = held ? <span id={reasonId}>{held}</span> : option.description;
          return (
            <SettingsRow key={option.id} label={option.label} {...(description ? { description } : {})}>
              {option.type === 'switch'
                ? <SettingsSwitch label={option.label} checked={values[option.id] === 'on'} disabled={Boolean(held)} {...(held ? { describedBy: reasonId } : {})}
                  onChange={(checked) => void set(option, checked ? 'on' : 'off')} />
                : (
                  <select className="tm-settings__select tm-settings__select--compact" aria-label={option.label} value={values[option.id]}
                    disabled={Boolean(held)} aria-describedby={held ? reasonId : undefined} onChange={(event) => void set(option, event.target.value)}>
                    {(option.choices ?? []).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                  </select>
                )}
            </SettingsRow>
          );
        })}
      </div>
      {restart ? <p className="tm-settings__line tm-settings__line--waiting" role="status">{restart.message}</p> : null}
    </details>
  );
}
