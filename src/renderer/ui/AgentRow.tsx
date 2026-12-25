import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from './Icon';
import { RUNNER_CONNECTION_WORDS, type ConnectionSignInMethod, type ConnectionSummary } from '../../shared/connections';
import {
  actionLabel,
  connectionLabel,
  disconnectWarning,
  signInMethods,
  sourceName,
  sourceView,
  type ConnectionAction,
  type DeclaredAgent
} from '../model/connections';
import { isAgentId } from '../../shared/agent';
import type { ProgramDownload } from '../../shared/programs';
import { groupedCode } from '../model/formatting';
import { ActionMenu } from './ActionMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyIconButton } from './CopyIconButton';
import { FactLine } from './FactLine';
import { KeyForm } from './KeyForm';
import { ProviderMark } from './ProviderMark';
import { BusyButton, useAction } from './useAction';
import { useNextStepFocus } from './useNextStepFocus';
import { Presence } from './presence';

/**
 * One agent's row in Settings › Agents, the same on This computer and on each
 * runner of the person's team: its mark and name, and, open, its ways of connecting as one
 * segmented choice and the chosen source's one step on the same line. What a step does is its
 * place's (`SourceSteps`): This computer's host and the desktop's key bridge, or the runner's
 * operations through the hub with a key or a plan's pasted code sealed to the runner.
 */

/** A step that asks first, and what it does once confirmed. */
export interface Confirmation {
  title: string;
  body: string;
  confirmLabel: string;
  run(): void;
}

/**
 * A plan's sign-in in its place: This computer's host, which opens its page itself, or the runner's,
 * whose page the person opens from its link, with each pasted code sealed to it.
 */
export interface SignInSteps {
  start(connectionId: string, method: ConnectionSignInMethod): Promise<ConnectionSummary>;
  /** A code the sign-in page showed, for that sign-in alone; one that did not get there rejects with the words to say. */
  submitCode(connectionId: string, signInId: string, code: string): Promise<ConnectionSummary>;
  cancel(signInId: string): Promise<ConnectionSummary>;
}

/** What a source's steps do in its place. */
export interface SourceSteps {
  /** Takes what a step answered of one connection; `replacing`: the id it had, which Forget changes. */
  take(connection: ConnectionSummary, replacing?: string): void;
  /** Sign out, or Remove key. */
  disconnect(connectionId: string): Promise<ConnectionSummary>;
  /** Forget, and what its confirmation says it removes; absent where nothing is forgotten (a team's key). */
  forget?: { run(connectionId: string): Promise<ConnectionSummary>; body: string };
  /** Its agent's download, where this computer has one; Cancel ends it, or the sign-in that waits for it. */
  download?: { start(): Promise<void>; cancel(): Promise<void> };
  /** Its place's sign-ins; absent where none is offered. */
  signIn?: SignInSteps;
  /**
   * Keeps a typed key; absent where no key is taken here. A key that did not get there rejects with
   * the words its line says.
   */
  saveKey?(connectionId: string, key: string): Promise<ConnectionSummary | void>;
  /** The facts said beside the key field, until the field has something else to say. */
  keyNote?: readonly string[];
  /** The fact said beside a plan's Sign in, until the line has something else to say: who else can use it. */
  signInNote?: string;
  /**
   * In place of the key field or a plan's sign-in while nothing can be sealed to the runner, its line;
   * and Trust new identity where the pin moved.
   */
  sealBlocked?: { line: string; tone: 'waiting' | 'blocked'; onTrust?(): void };
}

/** Which row of the pane is open: one at a time, across This computer and the runners. */
export interface OpenRow {
  open: string | undefined;
  toggle(id: string): void;
}

/** A step's confirmation, shown while one waits. */
export function ConfirmStep({ confirm, onClose }: { confirm: Confirmation | undefined; onClose(): void }) {
  return <Presence>{confirm ? (
    <ConfirmDialog title={confirm.title} body={confirm.body} confirmLabel={confirm.confirmLabel} onCancel={onClose}
      onConfirm={() => {
        onClose();
        confirm.run();
      }} />
  ) : null}</Presence>;
}

/** An agent's name led by its mark (DESIGN.md 8.3), the label of its row. */
export function AgentName({ agent }: { agent: DeclaredAgent }) {
  return <span className="tm-agent-name">{isAgentId(agent.id) ? <ProviderMark agentId={agent.id} /> : null}{agent.displayName}</span>;
}

/**
 * The ways an agent connects, as one segmented choice (DESIGN.md 10): its plan, an API key, its own
 * login where one is found, or on a runner the team's account. Choosing makes a way the agent's
 * active source at once. An agent with one way shows none: its step says it.
 */
export function SourceWays({ agent, options, chosenId, held, onChoose }: {
  agent: DeclaredAgent;
  options: readonly ConnectionSummary[];
  chosenId: string | undefined;
  /** A way found that cannot be chosen (its own login too new, or failing), and the id of the line that says why. */
  held?: { connectionId: string; reasonId: string };
  onChoose(connection: ConnectionSummary): void;
}) {
  if (options.length < 2) return null;
  return (
    <div className="segmented" role="group" aria-label={`How ${agent.displayName} connects`}>
      {options.map((connection) => {
        const disabled = held?.connectionId === connection.id;
        return (
          <button key={connection.id} type="button" className="segmented__btn" aria-pressed={connection.id === chosenId} disabled={disabled}
            {...(disabled ? { 'aria-describedby': held.reasonId } : {})} onClick={() => onChoose(connection)}>
            {sourceName(connection, agent)}
          </button>
        );
      })}
    </div>
  );
}

type Pending = ConnectionAction | 'SUBMIT_CODE' | 'SAVE_KEY' | 'FORGET';

/**
 * The open row's chosen source: what leads it (the ways, or a label) on its own line, then the
 * source's line and its step at the right: the step to connect it, a sign-in's next step (a device code with its copy
 * button, or a field for the code the sign-in page shows), or Sign out or Remove key. A key is typed
 * here and goes where its place keeps keys: the desktop's bridge to main, or sealed to the runner;
 * never to a host operation in the clear.
 */
export function SourceArea({ agent, connection, download, steps, lead, onConfirm }: {
  agent: DeclaredAgent;
  connection: ConnectionSummary;
  /** What its agent still downloads. */
  download?: ProgramDownload | undefined;
  steps: SourceSteps;
  lead?: ReactNode;
  onConfirm(confirmation: Confirmation): void;
}) {
  const { signIn, saveKey, forget } = steps;
  const view = sourceView(connection, agent, download);
  // The steps take the focus as the step changes; the ways before them never do.
  const stepsRef = useRef<HTMLDivElement>(null);
  const lineId = useId();
  // One step at a time; why the last failed, the line says until another runs.
  const action = useAction<Pending>();
  const pending = action.running;
  const failure = action.error?.message;
  const [code, setCode] = useState('');
  const id = connection.id;
  const name = connectionLabel(connection, agent);
  const signInId = connection.signIn?.id;
  const act = (step: Pending, work: () => Promise<ConnectionSummary | void>) => action.run(async () => {
    const answer = await work();
    // Forget answers with the connection that replaces it, under a new id.
    if (answer) steps.take(answer, id);
  }, step);
  const signOut = (step: 'SIGN_OUT' | 'SIGN_OUT_AGAIN' | 'REMOVE_KEY') => void act(step, () => steps.disconnect(id));
  const step = view.step;
  // A step that would send a secret to where nothing can be sealed now says why in its place.
  const blocked = view.keyField || view.primary === 'SIGN_IN' ? steps.sealBlocked : undefined;
  const keyField = view.keyField && Boolean(saveKey) && !blocked;
  const primary = blocked ? undefined : view.primary;
  // As the step changes, or ends, its next step takes the focus the control that started it gave up.
  useNextStepFocus(stepsRef, `${connection.state}:${step?.kind ?? ''}:${blocked ? 'blocked' : ''}:${keyField ? 'key' : ''}:${pending ? 'busy' : ''}`);

  const run = (action: ConnectionAction) => {
    switch (action) {
      case 'DOWNLOAD':
        return steps.download ? void act(action, steps.download.start) : undefined;
      case 'SIGN_IN':
        // Its place's first way: This computer's browser, a runner's device code where the plan has one.
        return signIn ? void act(action, () => signIn.start(id, signInMethods(connection, agent)[0] ?? 'BROWSER')) : undefined;
      case 'USE_CODE':
        // One sign-in at a time: a browser sign-in under way ends before the device code's starts.
        return signIn ? void act(action, async () => {
          if (signInId) await signIn.cancel(signInId);
          return signIn.start(id, 'DEVICE_CODE');
        }) : undefined;
      case 'CANCEL':
        return signIn && signInId ? void act(action, () => signIn.cancel(signInId)) : steps.download ? void act(action, steps.download.cancel) : undefined;
      case 'SIGN_OUT':
      case 'SIGN_OUT_AGAIN':
      case 'REMOVE_KEY': {
        // The page first says how many turns it stops; with none running, there is nothing to ask.
        const warning = disconnectWarning(connection.runningTurns);
        if (!warning) return signOut(action);
        const verb = action === 'REMOVE_KEY' ? 'Remove' : 'Sign out of';
        return onConfirm({ title: `${verb} ${name}?`, body: warning, confirmLabel: actionLabel(action, agent), run: () => signOut(action) });
      }
    }
  };
  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    const typed = code.trim();
    if (!typed || pending || !signInId || !signIn) return;
    void act('SUBMIT_CODE', async () => {
      const answer = await signIn.submitCode(id, signInId, typed);
      setCode('');
      return answer;
    });
  };
  // Its place keeps it, and says so with `connection.updated`; the form forgets it once it got there.
  const submitKey = (typed: string): Promise<boolean> => (saveKey ? action.run(async () => {
    const answer = await saveKey(id, typed);
    if (answer) steps.take(answer);
  }, 'SAVE_KEY') : Promise.resolve(false));
  const busy = Boolean(pending);
  const button = (step: ConnectionAction, primary: boolean) => {
    // The plan is named by the way chosen beside it: its step is "Sign in".
    const label = download?.error && primary ? 'Try again' : step === 'SIGN_IN' ? 'Sign in' : actionLabel(step, agent);
    return (
      <BusyButton key={step} className={primary ? 'primary-button' : step === 'USE_CODE' ? 'ghost-button' : 'outline-button'}
        {...(primary ? { 'data-next-step': '' } : {})} state={action.state(step)} label={label} busyLabel={pendingLabel(step)} disabled={busy} onClick={() => run(step)} />
    );
  };
  // One line: why nothing can be sent from here, why the last key did not get there, the source's
  // own state (connected, the account alone: the row's state names the plan), or the fact beside the field.
  const own = connection.state === 'connected' && connection.account && !download ? [connection.account.label] : view.line;
  const lineText = blocked ? [blocked.line]
    : failure ? [failure]
      : own.length ? own
        : keyField && steps.keyNote ? steps.keyNote
          : primary === 'SIGN_IN' && steps.signInNote ? [steps.signInNote] : [];
  const tone = blocked ? blocked.tone : failure ? 'blocked' : view.tone;
  // The line is a live region: a sign-in finishing in the browser, a code, an error, read out as they come.
  const line = (
    <p id={lineId} className={tone ? `tm-settings__line tm-settings__line--${tone}` : 'tm-settings__line'} role="status">
      {lineText.length ? <FactLine facts={lineText} /> : null}
      {view.command ? <> <code>{view.command}</code></> : null}
      {view.percent === undefined ? null : (
        <span className="tm-visually-hidden" role="progressbar" aria-label={`${agent.displayName} download progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} />
      )}
    </p>
  );
  const trust = blocked?.onTrust;
  // The sign-in page's link, where its place did not open it (a runner's), or to open it again.
  const page = step?.url;
  const forgets = view.forget ? forget : undefined;
  // A source with nothing to say and no step keeps only its live region, which takes no line's height.
  const stands = lineText.length > 0 || Boolean(trust || keyField || step || page || primary || forgets) || view.secondary.length > 0;

  return <>
    {lead ? <div className="tm-settings__open-line">{lead}</div> : null}
    {stands ? <div className="tm-settings__open-line">
      {line}
      <div ref={stepsRef} className="tm-settings__steps">
        {trust ? (
          <button type="button" className="outline-button" data-next-step="" disabled={busy} onClick={trust}>{RUNNER_CONNECTION_WORDS.trustNewIdentity}</button>
        ) : null}
        {keyField ? (
          <KeyForm label={name} placeholder="API key" submit={['Save', 'Saving…']} invalid={tone === 'blocked'} {...(lineText.length ? { describedBy: lineId } : {})}
            state={action.state('SAVE_KEY')} disabled={busy && pending !== 'SAVE_KEY'} onSave={submitKey} />
        ) : null}
        {view.command ? <CopyIconButton value={view.command} label="Copy command" size={13} className="tm-iconbtn" /> : null}
        {step?.kind === 'DEVICE_CODE' ? (
          <span className="tm-team-settings__code">
            <code className="tm-team-settings__user-code">{groupedCode(step.code)}</code>
            <CopyIconButton value={step.code} label="Copy code" size={13} className="tm-iconbtn tm-team-settings__copy" />
          </span>
        ) : null}
        {view.secondary.map((action) => button(action, false))}
        {page ? <a className="outline-button" href={page} target="_blank" rel="noopener noreferrer" data-next-step="">Open page</a> : null}
        {step?.kind === 'PASTE_CODE' ? (
          <form className="tm-key-form" onSubmit={submitCode}>
            <input className="tm-settings__input tm-key-form__code" aria-label="Code from the sign-in page" value={code} disabled={busy}
              aria-invalid={Boolean(step.rejected)} aria-describedby={lineId}
              autoComplete="off" spellCheck={false} data-next-step="" onChange={(event) => setCode(event.target.value)} />
            <BusyButton type="submit" className="primary-button" state={action.state('SUBMIT_CODE')} label="Sign in" busyLabel="Signing in…" disabled={busy || !code.trim()} />
          </form>
        ) : null}
        {primary ? button(primary, true) : null}
        {forgets ? (
          <ActionMenu className="tm-settings__more" label={`More for ${name}`} tooltip="More" side="bottom"
            trigger={<Icon name="more" />}
            items={[{ label: 'Forget…', danger: true, onSelect: () => onConfirm({
              title: `Forget ${name}?`, body: forgets.body, confirmLabel: `Forget ${name}`,
              run: () => void act('FORGET', () => forgets.run(id))
            }) }]} />
        ) : null}
      </div>
    </div> : line}
  </>;
}

function pendingLabel(action: ConnectionAction): string {
  switch (action) {
    case 'DOWNLOAD':
    case 'SIGN_IN':
    case 'USE_CODE':
      return 'Starting…';
    case 'CANCEL': return 'Canceling…';
    case 'SIGN_OUT':
    case 'SIGN_OUT_AGAIN':
      return 'Signing out…';
    case 'REMOVE_KEY': return 'Removing…';
  }
}
