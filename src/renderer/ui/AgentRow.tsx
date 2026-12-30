import { useId, useRef, useState, type ReactNode } from 'react';
import { RUNNER_CONNECTION_WORDS, type ConnectionSignInMethod, type ConnectionSummary } from '../../shared/connections';
import {
  actionLabel,
  connectionErrorWords,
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
import { TextField } from '../parts/TextField';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Menu } from '../parts/Menu';
import { ConfirmDialog } from '../parts/Dialog';
import { KeyForm } from './KeyForm';
import { Mark } from '../parts/Mark';
import { useAction } from '../parts/useAction';
import { useNextStepFocus } from './useNextStepFocus';
import { Presence } from '../parts/presence';
import { Segmented } from '../parts/Segmented';
import { Code } from '../parts/Code';
import { Line, FactLine } from '../parts/Line';
import { Text } from '../parts/Text';
import { Progress } from '../parts/progress';
import { settingTone } from './settingsList';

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
  /** This place has nowhere safe to keep a key, which the line then says in place of the field. */
  keepsNoKey?: true;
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

/** An agent's mark, before its name in the list of agents (DESIGN.md 8.3). */
export const agentMark = (agent: DeclaredAgent) => (isAgentId(agent.id) ? <Mark agent={agent.id} /> : undefined);

/**
 * The ways an agent connects, as one segmented choice (DESIGN.md 10): its plan, an API key, its own
 * login where one is found, or on a runner the team's account. Choosing makes a way the agent's
 * active source at once. An agent with one way shows none: its step says it.
 */
export function SourceWays({ agent, options, chosenId, held, onChoose }: {
  agent: DeclaredAgent;
  options: readonly ConnectionSummary[];
  chosenId: string | undefined;
  /** A way found that cannot be chosen (its own login too new, or failing), and why. */
  held?: { connectionId: string; reason: string };
  onChoose(connection: ConnectionSummary): void;
}) {
  if (options.length < 2) return null;
  return (
    <Segmented label={`How ${agent.displayName} connects`} value={chosenId} onChange={(id) => onChoose(options.find((connection) => connection.id === id)!)}
      options={options.map((connection) => ({ value: connection.id, label: sourceName(connection, agent), ...(held?.connectionId === connection.id ? { held: held.reason } : {}) }))} />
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
  const stepsRef = useRef<HTMLElement>(null);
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
  const keyless = view.keyField && !blocked && steps.keepsNoKey;
  const primary = blocked ? undefined : view.primary;
  // As the step changes, or ends, its next step takes the focus the control that started it gave up.
  const next = useNextStepFocus(stepsRef, `${connection.state}:${step?.kind ?? ''}:${blocked ? 'blocked' : ''}:${keyField ? 'key' : ''}:${pending ? 'busy' : ''}`);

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
  const submitCode = () => {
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
      <Button key={step} {...(primary ? { ref: next, look: 'main' } : {})} state={action.state(step)} busy={pendingLabel(step)} disabled={busy} onPress={() => run(step)}>{label}</Button>
    );
  };
  // One line: why nothing can be sent from here, why the last key did not get there, the source's
  // own state (connected, the account alone: the row's state names the plan), or the fact beside the field.
  const own = connection.state === 'connected' && connection.account && !download ? [connection.account.label] : view.line;
  const lineText = blocked ? [blocked.line]
    : keyless ? [connectionErrorWords('KEYCHAIN_UNAVAILABLE', connection, agent)]
    : failure ? [failure]
      : own.length ? own
        : keyField && steps.keyNote ? steps.keyNote
          : primary === 'SIGN_IN' && steps.signInNote ? [steps.signInNote] : [];
  const tone = blocked ? blocked.tone : keyless ? 'waiting' : failure ? 'blocked' : view.tone;
  // The line is a live region: a sign-in finishing in the browser, a code, an error, read out as they come.
  const line = (
    <Text id={lineId} role="note" tone={tone ? settingTone(tone) : 'quiet'}>
      {lineText.length ? <FactLine facts={lineText} /> : null}
      {view.command ? <> <Text role="code">{view.command}</Text></> : null}
      {view.percent === undefined ? null : <Progress label={`${agent.displayName} download progress`} percent={view.percent} />}
    </Text>
  );
  const trust = blocked?.onTrust;
  // The sign-in page's link, where its place did not open it (a runner's), or to open it again.
  const page = step?.url;
  const forgets = view.forget ? forget : undefined;
  // A source with nothing to say and no step keeps only its live region, which takes no line's height.
  const stands = lineText.length > 0 || Boolean(trust || keyField || step || page || primary || forgets) || view.secondary.length > 0;

  return <>
    {lead ? <Line>{lead}</Line> : null}
    <Line live wraps ref={stepsRef} {...(stands ? { end: <>
        {trust ? (
          <Button ref={next} disabled={busy} onPress={trust}>{RUNNER_CONNECTION_WORDS.trustNewIdentity}</Button>
        ) : null}
        {keyField ? (
          <KeyForm label={name} placeholder="API key" submit={['Save', 'Saving…']} invalid={tone === 'blocked'} {...(lineText.length ? { describedBy: lineId } : {})}
            state={action.state('SAVE_KEY')} disabled={busy && pending !== 'SAVE_KEY'} fieldRef={next} onSave={submitKey} />
        ) : null}
        {view.command ? <IconButton copies={view.command} label="Copy command" /> : null}
        {step?.kind === 'DEVICE_CODE' ? (
          <Code copies={step.code} label="Copy code">{groupedCode(step.code)}</Code>
        ) : null}
        {view.secondary.map((action) => button(action, false))}
        {page ? <Button ref={next} href={page}>Open page</Button> : null}
        {step?.kind === 'PASTE_CODE' ? (
          <Line onSubmit={submitCode}>
            <TextField ref={next} label="Code from the sign-in page" value={code} disabled={busy} invalid={Boolean(step.rejected)} describedBy={lineId} autoComplete="off" onChange={setCode} />
            <Button look="main" state={action.state('SUBMIT_CODE')} busy="Signing in…" submits disabled={busy || !code.trim()}>Sign in</Button>
          </Line>
        ) : null}
        {primary ? button(primary, true) : null}
        {forgets ? (
          <Menu label={`More for ${name}`} tooltip="More" side="bottom"
            items={[{ label: 'Forget…', danger: true, onSelect: () => onConfirm({
              title: `Forget ${name}?`, body: forgets.body, confirmLabel: `Forget ${name}`,
              run: () => void act('FORGET', () => forgets.run(id))
            }) }]} />
        ) : null}
      </> } : {})}>{line}</Line>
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
