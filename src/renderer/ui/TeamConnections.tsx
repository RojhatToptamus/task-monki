import { Pending } from './pending';
import { useEffect, useState, type ReactNode } from 'react';
import { RUNNER_CONNECTION_WORDS, type ConnectionSummary } from '../../shared/connections';
import type { SealedValue, SealPurpose } from '../../shared/seal';
import { takesOwnAccounts } from '../../shared/host/hubLink';
import type { ConnectionsStore, RunnerConnectionOperations, TeamConnectionOperations } from '../api/connections';
import { HostRequestError } from '../api/hostTransports';
import type { TeamRunner } from '../api/hubClient';
import { SealSendError, sealReadiness, sendSealed, type RunnerConnectionFactsWithKey, type RunnerIdentities } from '../api/runnerConnections';
import { agentSourceState } from '../model/agentSourceState';
import type { DeclaredAgent } from '../model/connections';
import { refusalFailure, runnerCard, runnerFailureWords, sealBlocked, type RunnerCard, type RunnerFailure, type RunnerKeyFacts, type Sealing } from '../model/runnerConnections';
import { runnerStateWords } from '../model/team';
import { AgentName, ConfirmStep, SourceArea, SourceWays, type Confirmation, type OpenRow, type SourceSteps } from './AgentRow';
import { SettingsDisclosureRow, SettingsRow, SettingsState, SettingsSubsection } from './SettingsPane';
import { useConnections } from './useConnections';

/** The person's own connections on their team's runners, as the hub carries them. */
export interface RunnerConnectionsAccess {
  /** The person, whom a seal is bound to: the runner checks it against the sender its token names. */
  personId: string;
  /** The store and operations of the person's own connections on a runner. */
  of(hostId: string): { store: ConnectionsStore; ops: RunnerConnectionOperations };
  /** The runner as the hub's directory says it now, read again after a refused seal. */
  readRunner(hostId: string): Promise<TeamRunner | undefined>;
  /** The team's connections on a runner, where the person is an owner or admin of its team; undefined for a member. */
  team?(runner: TeamRunner): { ops: TeamConnectionOperations } | undefined;
  /** The desktop's pins of runners' host keys; the browser has none. */
  identities?: RunnerIdentities;
}

/** Settings › Agents' runners: those of the person's teams, and their own connections there. */
export interface TeamConnections {
  /** Every runner of the person's teams; undefined while they are first read. */
  runners?: readonly TeamRunner[];
  /** The first read of the runners failed: the section says so, with Try again. */
  unread?: { retry(): void };
  /** Each team's name by its id, where the person is in more than one: each runner says its team. */
  teams?: Readonly<Record<string, string>>;
  /** Absent before the hub session knows the person: each row says what its runner uses. */
  connections?: RunnerConnectionsAccess;
}

/**
 * Each runner of the person's teams as its own group, named by the runner (its
 * team beside it where they are in several), one row per agent the runner declares, as This
 * computer's are, with no switch and no Options. Where the runner takes people's own accounts, the person
 * chooses between their own plan, signed in there by a device code or with its code sealed here to
 * the runner, their own API key where the runner keeps keys, sealed likewise, and the
 * team's account; elsewhere the row says the team's account. A runner that is away says so once and
 * offers nothing. An owner or admin of the runner's team also keeps the team's API key for each
 * agent inside its open row. `alone`: no This computer before them, so no runners says so.
 */
export function TeamConnectionsSection({ team, alone, rows }: { team: TeamConnections; alone: boolean; rows: OpenRow }) {
  const [confirm, setConfirm] = useState<Confirmation>();
  const { runners, unread } = team;
  return (
    <>
      {!runners && unread ? (
        <div className="tm-error tm-error--action" role="alert">
          <span>{RUNNER_CONNECTION_WORDS.runnersUnread}</span>
          <button type="button" className="ghost-button button--sm" onClick={unread.retry}>Try again</button>
        </div>
      ) : !runners
        // A quick read shows nothing; a slow one says so after the pending delay (DESIGN.md 6.5).
        ? <Pending><p className="tm-settings__empty" role="status">Checking agents…</p></Pending>
        : runners.length === 0 ? (alone ? <p className="tm-settings__empty">No runners</p> : null) : runners.map((runner) => (
          <RunnerGroup key={runner.hostId} runner={runner} {...(team.teams?.[runner.organizationId] ? { teamName: team.teams[runner.organizationId] } : {})}
            {...(team.connections ? { access: team.connections } : {})} rows={rows} onConfirm={setConfirm} />
        ))}
      <ConfirmStep confirm={confirm} onClose={() => setConfirm(undefined)} />
    </>
  );
}

/** A runner's group and rows, and what this client knows of sealing to it. */
function RunnerGroup({ runner, teamName, access, rows, onConfirm }: {
  runner: TeamRunner;
  teamName?: string;
  access?: RunnerConnectionsAccess;
  rows: OpenRow;
  onConfirm(confirmation: Confirmation): void;
}) {
  // What a step on this runner's rows did not do, in the runner's words, said under its rows.
  const [error, setError] = useState<string>();
  const online = runner.state === 'ONLINE';
  const facts = runner.connections;
  // The person's own connections are read only where the runner takes them.
  const reads = online && takesOwnAccounts(facts) && access ? access.of(runner.hostId) : undefined;
  const read = useConnections(reads?.store, false);
  const sealing = useSealing(runner.hostId, facts, access);
  // Checked against the runner as the page opens, and again as the runner comes back.
  const store = reads?.store;
  useEffect(() => {
    if (store) void store.refresh({ check: true });
  }, [store]);
  const cardRead = {
    ...(read.connections ? { connections: read.connections } : {}),
    ...(read.active ? { active: read.active } : {}),
    ...(read.error ? { error: { offline: Boolean(read.offline) } } : {})
  };
  const away = !online || Boolean(read.offline);
  const steps: RunnerSteps | undefined = reads && access && facts
    ? { access, reads, facts, sealing: sealing.state, ...(sealing.trust ? { trust: sealing.trust } : {}) } : undefined;
  // An owner's or admin's: the team's keys where the runner keeps keys.
  const team = steps ? access?.team?.(runner) : undefined;
  const teamKeys = useTeamKeys(facts?.personalKeys === 'AVAILABLE' ? team?.ops : undefined,
    (caught) => setError(refusal(caught, 'FAILED', facts).message));
  return (
    <SettingsSubsection title={runner.name} {...(teamName ? { action: <SettingsState text={teamName} /> } : {})}>
      {away ? (
        // Said once for the runner, and read out as it goes or comes back.
        <p className="tm-settings__empty" role="status">{online ? 'Unreachable' : runnerStateWords(runner)}</p>
      ) : facts?.agents.length ? (
        <div className="tm-settings__list">
          {/* Its agents, as its `facts` declare them: none until the hub hears from it. */}
          {facts.agents.map((agent) => {
            const keyWay = agent.ways.find((way) => way.runner && way.way === 'KEY');
            const teamKey = keyWay && steps && team ? teamKeys.connections?.find((connection) => connection.runtimeId === agent.id && connection.kind === keyWay.kind) : undefined;
            // Before the session knows the person, a runner that takes people's accounts shows the team's alone.
            const card = runnerCard({ agent, online, ...(facts && (access || !takesOwnAccounts(facts)) ? { facts } : {}), read: cardRead });
            return (
              <RunnerAgentRow key={agent.id} agent={agent} runner={runner} card={card} {...(steps ? { steps } : {})} rows={rows} onConfirm={onConfirm} onError={setError}>
                {steps && team && teamKey ? (
                  <TeamKey agent={agent} runner={runner} connection={teamKey} steps={steps} ops={team.ops} keys={teamKeys}
                    onConfirm={onConfirm} onError={setError} />
                ) : null}
              </RunnerAgentRow>
            );
          })}
        </div>
      ) : (
        // Never a bare title: why the group holds no row, in one line.
        <p className="tm-settings__empty" role="status">{facts ? RUNNER_CONNECTION_WORDS.noAgents : RUNNER_CONNECTION_WORDS.agentsUnreported}</p>
      )}
      {error && !away ? <p className="tm-error" role="alert">{error}</p> : null}
    </SettingsSubsection>
  );
}

/**
 * Whether this client can seal a key or a code to the runner now, checked as its facts arrive:
 * WebCrypto, the seal key's signature, and the desktop's pin. Trusting a new identity pins the new
 * host key.
 */
function useSealing(hostId: string, facts: TeamRunner['connections'], access: RunnerConnectionsAccess | undefined) {
  const [state, setState] = useState<{ key: string; sealing: Sealing }>();
  const [trusted, setTrusted] = useState(0);
  const sealKey = facts?.sealKey;
  const takes = takesOwnAccounts(facts);
  // What the answer depends on, as one value: a new directory read of the same facts checks nothing again.
  const key = takes && sealKey && access
    ? [hostId, facts.hostPublicKey, sealKey.keyId, sealKey.publicKey, sealKey.signature, trusted].join('\n') : undefined;
  useEffect(() => {
    if (!key || !facts || !access) return undefined;
    let current = true;
    void sealReadiness({ hostId, facts, ...(access.identities ? { identities: access.identities } : {}) })
      .then((sealing) => { if (current) setState({ key, sealing }); }, () => { if (current) setState({ key, sealing: 'UNVERIFIED' }); });
    return () => {
      current = false;
    };
    // `key` holds every fact the check reads.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const trust = access?.identities && facts ? () => {
    access.identities!.pin(hostId, facts.hostPublicKey);
    setTrusted((count) => count + 1);
  } : undefined;
  // A runner that takes accounts and states no seal key takes nothing sealed.
  const unsigned = takes && !sealKey;
  const sealing: Sealing = unsigned ? 'UNVERIFIED' : state && state.key === key ? state.sealing : 'CHECKING';
  return { state: sealing, ...(trust ? { trust } : {}) };
}

/**
 * The team's key connections on a runner, an owner's or admin's: read as its group shows, again
 * as the runner comes back, and after each team step answers; nothing while `ops` is absent.
 */
function useTeamKeys(ops: TeamConnectionOperations | undefined, onError: (caught: unknown) => void) {
  const [connections, setConnections] = useState<readonly ConnectionSummary[]>();
  const [answers, setAnswers] = useState(0);
  const reading = ops ? answers : undefined;
  useEffect(() => {
    if (reading === undefined || !ops) return undefined;
    let current = true;
    void ops.listTeamConnections().then((read) => { if (current) setConnections(read); }, (caught: unknown) => { if (current) onError(caught); });
    return () => {
      current = false;
    };
    // `reading` changes with each answer, and as the admin's calls come or go.
  }, [reading]); // eslint-disable-line react-hooks/exhaustive-deps
  const read = () => setAnswers((count) => count + 1);
  return {
    ...(ops && connections ? { connections } : {}),
    read,
    /** What a team step answered, shown at once, then the list read again. */
    take(connection: ConnectionSummary) {
      setConnections((known) => known?.map((row) => (row.id === connection.id ? connection : row)));
      read();
    }
  };
}

/** A step on a runner that did not happen, in the runner's words; `missing`: read again where the runner no longer knows its connection. */
function refusal(caught: unknown, otherwise: RunnerFailure, facts: RunnerKeyFacts | undefined, missing?: () => void): Error {
  if (missing && caught instanceof HostRequestError && caught.code === 'NOT_FOUND') missing();
  const failure = caught instanceof SealSendError ? (caught.reason === 'NOT_SENT' ? otherwise : caught.reason)
    : caught instanceof HostRequestError ? refusalFailure(caught, facts?.personalKeys) : undefined;
  return new Error(runnerFailureWords(failure ?? otherwise));
}

/**
 * Seals a secret here to the runner for the person, a connection and a fresh challenge from `ops`,
 * and sends it with `send`; the team's key is sealed as its admin's.
 */
function sealTo(steps: RunnerSteps, hostId: string, ops: Pick<RunnerConnectionOperations, 'getSealChallenge'>) {
  const { access, facts } = steps;
  return (purpose: SealPurpose, connectionId: string, value: string, send: (sealed: SealedValue) => Promise<ConnectionSummary>) => sendSealed({
    ops, purpose, hostId, personId: access.personId, connectionId, value, facts, send,
    readFacts: async () => (await access.readRunner(hostId))?.connections,
    ...(access.identities ? { identities: access.identities } : {})
  });
}

/** In place of a key's field or a plan's sign-in while nothing can be sealed to the runner, its line, and Trust new identity where the pin moved. */
function sealBlockedStep(steps: RunnerSteps): Pick<SourceSteps, 'sealBlocked'> {
  const blocked = sealBlocked(steps.sealing);
  return blocked ? { sealBlocked: { line: blocked.line, tone: blocked.tone, ...(blocked.trust && steps.trust ? { onTrust: steps.trust } : {}) } } : {};
}

/** What a runner card's steps reach: the person's own connections there, and how a secret is sealed to it. */
interface RunnerSteps {
  access: RunnerConnectionsAccess;
  reads: { store: ConnectionsStore; ops: RunnerConnectionOperations };
  facts: RunnerConnectionFactsWithKey;
  sealing: Sealing;
  trust?: () => void;
}

/**
 * One agent on a runner: what it runs on at the right, and open, where the person may choose, its ways
 * and step, or that the runner offers the team's account alone. The team's key, for its admins, stands
 * as its own part of the open row. Only a row still being read does not open.
 */
function RunnerAgentRow({ agent, runner, card, steps, rows, onConfirm, onError, children }: {
  agent: DeclaredAgent;
  runner: TeamRunner;
  card: RunnerCard;
  steps?: RunnerSteps;
  rows: OpenRow;
  onConfirm(confirmation: Confirmation): void;
  onError(message: string | undefined): void;
  /** At the open row's foot: the team's key, for its admins. */
  children?: ReactNode;
}) {
  const id = `${runner.hostId}:${agent.id}`;
  const name = `${agent.displayName} on ${runner.name}`;
  const label = <AgentName agent={agent} />;
  if (card.kind === 'SOURCES' && steps) {
    const state = agentSourceState(card.connections.find((connection) => connection.id === card.chosen?.id), agent);
    return (
      <SettingsDisclosureRow name={name} label={label} state={state.text} tone={state.tone} open={rows.open === id} onToggle={() => rows.toggle(id)}>
        <RunnerSources agent={agent} runner={runner} card={card} steps={steps} onConfirm={onConfirm} onError={onError} />
        {children}
      </SettingsDisclosureRow>
    );
  }
  if (card.kind === 'TEAM') {
    return (
      <SettingsDisclosureRow name={name} label={label} state={RUNNER_CONNECTION_WORDS.teamAccount} open={rows.open === id} onToggle={() => rows.toggle(id)}>
        <p className="tm-settings__line">{RUNNER_CONNECTION_WORDS.teamAccountOnly}</p>
        {children}
      </SettingsDisclosureRow>
    );
  }
  return (
    <SettingsRow name={name} label={label}>
      {card.kind === 'UNREAD' ? (
        <div className="tm-settings__steps">
          <SettingsState text={RUNNER_CONNECTION_WORDS.unread} tone="blocked" />
          {steps ? <button type="button" className="outline-button" onClick={() => void steps.reads.store.refresh({ check: true })}>Try again</button> : null}
        </div>
      ) : card.kind === 'CHECKING'
        // A quick read shows nothing; a slow one says so after the pending delay (DESIGN.md 6.5).
        ? <Pending><span className="tm-settings__state" role="status">Checking…</span></Pending>
        : <SettingsState text={RUNNER_CONNECTION_WORDS.teamAccount} />}
    </SettingsRow>
  );
}

/**
 * What pays for an agent on a runner, and the chosen source's line and step: the person's own plan,
 * signed in on the runner by a device code they enter at its provider's page or with the code
 * pasted here sealed to it; their own key, typed here and sealed likewise; never a key or a
 * pasted code in the clear; or the team's account.
 */
function RunnerSources({ agent, runner, card, steps, onConfirm, onError }: {
  agent: DeclaredAgent;
  runner: TeamRunner;
  card: Extract<RunnerCard, { kind: 'SOURCES' }>;
  steps: RunnerSteps;
  onConfirm(confirmation: Confirmation): void;
  onError(message: string | undefined): void;
}) {
  const { facts } = steps;
  const { store, ops } = steps.reads;
  // The choice shows at once; the runner's answer follows.
  const [choosing, setChoosing] = useState<string>();
  const chosenId = choosing ?? card.chosen?.id;
  const chosen = card.connections.find((connection) => connection.id === chosenId);
  const refused = (caught: unknown, otherwise: RunnerFailure) => refusal(caught, otherwise, facts, () => void store.refresh());
  const choose = async (connection: ConnectionSummary) => {
    if (connection.id === chosenId) return;
    setChoosing(connection.id);
    onError(undefined);
    try {
      store.takeActive(await ops.setActiveConnection({ runtimeId: agent.id, connectionId: connection.id }));
    } catch (caught) {
      onError(refused(caught, 'FAILED').message);
    } finally {
      setChoosing(undefined);
    }
  };
  const seal = sealTo(steps, runner.hostId, ops);
  const sourceSteps: SourceSteps = {
    take: (connection, replacing) => store.take(connection, replacing),
    disconnect: (connectionId) => ops.disconnectConnection({ connectionId }).catch((caught: unknown) => { throw refused(caught, 'FAILED'); }),
    forget: {
      run: (connectionId) => ops.forgetConnection({ connectionId }).catch((caught: unknown) => { throw refused(caught, 'FAILED'); }),
      body: 'What it keeps on this runner is removed.'
    },
    keyNote: [RUNNER_CONNECTION_WORDS.operatorCanRead],
    signInNote: RUNNER_CONNECTION_WORDS.operatorCanUseSignIn,
    ...sealBlockedStep(steps),
    // The runner signs a plan in: the person opens its page here, and enters
    // the device code it shows there, or pastes back the code that page shows, which reaches the
    // runner only sealed.
    signIn: {
      start: (connectionId, method) => ops.startConnectionSignIn({ connectionId, method })
        .catch((caught: unknown) => { throw refused(caught, 'FAILED'); }),
      submitCode: (connectionId, signInId, code) => seal('connection-code', connectionId, code, (sealed) => ops.submitConnectionCode({ connectionId, signInId, sealed }))
        .catch((caught: unknown) => { throw refused(caught, 'CODE_NOT_SENT'); }),
      cancel: (signInId) => ops.cancelConnectionSignIn({ signInId }).catch((caught: unknown) => { throw refused(caught, 'FAILED'); })
    },
    // No field until this client can seal to the runner's checked key.
    ...(steps.sealing === 'READY' ? {
      saveKey: async (connectionId: string, key: string) => {
        try {
          const answer = await seal('connection-key', connectionId, key, (sealed) => ops.addConnectionKey({ connectionId, sealed }));
          // A key added where nothing was chosen becomes the person's source there: the choice is read again.
          void store.refresh();
          return answer;
        } catch (caught) {
          throw refused(caught, 'KEY_NOT_SENT');
        }
      }
    } : {})
  };
  const ways = <SourceWays agent={agent} options={card.sources} chosenId={chosenId} onChoose={(connection) => void choose(connection)} />;
  return chosen
    ? <SourceArea key={chosen.id} agent={agent} connection={chosen} steps={sourceSteps} lead={ways} onConfirm={onConfirm} />
    : <div className="tm-settings__open-line">{ways}</div>;
}

/**
 * Which credential the team's account is for an agent on a runner, its admins', at the open
 * row's foot: the team's API key, typed here and sealed to the runner as the admin's, as a person's
 * own key is, or without one the runner's own account. Kept, the key pays for every turn there on no
 * member's own source; Remove key returns them to the runner's own account.
 */
function TeamKey({ agent, runner, connection, steps, ops, keys, onConfirm, onError }: {
  agent: DeclaredAgent;
  runner: TeamRunner;
  connection: ConnectionSummary;
  steps: RunnerSteps;
  ops: TeamConnectionOperations;
  keys: { read(): void; take(connection: ConnectionSummary): void };
  onConfirm(confirmation: Confirmation): void;
  onError(message: string | undefined): void;
}) {
  const refused = (caught: unknown, otherwise: RunnerFailure) => refusal(caught, otherwise, steps.facts, keys.read);
  const seal = sealTo(steps, runner.hostId, ops);
  const keySteps: SourceSteps = {
    take: (answer) => {
      keys.take(answer);
      // The admin's own choice of the team's source reads the team's key too.
      void steps.reads.store.refresh();
    },
    disconnect: (connectionId) => ops.removeTeamConnectionKey({ connectionId }).catch((caught: unknown) => { throw refused(caught, 'FAILED'); }),
    keyNote: ['Runner\'s own account', RUNNER_CONNECTION_WORDS.operatorCanRead],
    ...sealBlockedStep(steps),
    // No field until this client can seal to the runner's checked key.
    ...(steps.sealing === 'READY' ? {
      saveKey: (connectionId: string, key: string) => seal('connection-key', connectionId, key, (sealed) => ops.addTeamConnectionKey({ connectionId, sealed }))
        .catch((caught: unknown) => { throw refused(caught, 'KEY_NOT_SENT'); })
    } : {})
  };
  return (
    <div className="tm-settings__part" role="group" aria-label={RUNNER_CONNECTION_WORDS.teamAccount}>
      <SourceArea key={connection.id} agent={agent} connection={connection} steps={keySteps}
        lead={<span className="tm-settings__k">{RUNNER_CONNECTION_WORDS.teamAccount}</span>} onConfirm={onConfirm} />
    </div>
  );
}
