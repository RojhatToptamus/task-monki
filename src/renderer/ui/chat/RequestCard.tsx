import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import type {
  AgentCommandApprovalRequest, AgentFileChangeApprovalRequest, AgentInteractionDecision, AgentJsonValue, AgentMcpElicitationRequest,
  AgentPermissionApprovalRequest, AgentSessionRecord, AgentUserInputRequest, InteractionRequestRecord
} from '../../../shared/contracts';
import { HUB_REFUSED_DECISIONS } from '../../../shared/host/operations/remoteInputs';
import { errorDetail } from '../../api/hostTransports';
import { serves } from '../../api/hostClient';
import { availableProviderCommandOptions, requestedEdits } from '../../model/agentPermissions';
import { displayApprovalCommand, isWithinWorktree, withoutWorktreePath } from '../../model/approvalCommand';
import { abbreviateHomePath } from '../../model/repositories';
import { ActionMenu } from '../ActionMenu';
import { DisclosureChevron } from '../DisclosureChevron';
import { useHost } from '../hostContext';
import { ActionButton, useAction, type Action } from '../useAction';
import { IS_MAC, shortcut } from '../shortcut';
import { WorkingMark } from './WorkingMark';
import { Select } from '../Select';

const QUICK_KEYS = 9;

type Respond = (decision: AgentInteractionDecision, reason?: string) => Promise<void>;

/**
 * What the agent asks, above the field. A permission is a question with No and Yes, and the No can
 * carry its reason. A question with choices is answered with one press; the field takes any other
 * answer. While the answers cannot be sent, the card says why in their place.
 */
export function RequestCard({ requests, sessions, agentDecides = false, unavailable, readOnly, onRespond }: {
  requests: readonly InteractionRequestRecord[];
  sessions: readonly AgentSessionRecord[];
  /** Offers to leave open questions to the agent. */
  agentDecides?: boolean;
  /** Why no answer can be sent now. */
  unavailable?: string;
  /** Whom the request waits for, where the reader is not the one who answers. */
  readOnly?: string;
  onRespond(request: InteractionRequestRecord, decision: AgentInteractionDecision, reason?: string): Promise<void>;
}) {
  const open = useMemo(() => openRequests(requests), [requests]);
  const request = open[0];
  if (!request) return null;
  return (
    <OpenRequest key={request.id} request={request} more={open.length - 1} agentDecides={agentDecides}
      worktreePath={sessions.find((session) => session.id === request.sessionId)?.worktreePath}
      held={readOnly ?? unavailable} respond={(decision, reason) => onRespond(request, decision, reason)} />
  );
}

function OpenRequest({ request, more, worktreePath, held, agentDecides, respond }: {
  request: InteractionRequestRecord;
  more: number;
  worktreePath: string | undefined;
  held: string | undefined;
  agentDecides: boolean;
  respond: Respond;
}) {
  const answer = useAction();
  const title = useId();
  const card = useRef<HTMLElement>(null);
  const waits = request.status === 'PENDING' && !answer.running;
  const error = errorDetail(answer.error) ?? answer.error?.message;
  const parts = { request, worktreePath, answer, respond, enabled: waits && held === undefined };
  const warnings = request.type === 'USER_INPUT' ? [] : request.policyWarnings;
  return (
    <section ref={card} className="tm-chat-request" aria-labelledby={title} data-kind={request.type === 'USER_INPUT' ? 'question' : 'permission'} id="action-required">
      <h2 id={title}><WorkingMark state="waiting" />{requestTitle(request, worktreePath)}</h2>
      {request.type === 'COMMAND_APPROVAL' ? <Command {...parts} warnings={warnings} />
        : request.type === 'FILE_CHANGE_APPROVAL' ? <FileChange {...parts} warnings={warnings} />
          : request.type === 'PERMISSION_APPROVAL' ? <Access {...parts} warnings={warnings} />
            : request.type === 'MCP_ELICITATION' ? <ToolForm {...parts} warnings={warnings} />
              : request.type === 'USER_INPUT' ? <Questions {...parts} card={card} agentDecides={agentDecides} />
                : <p className="tm-chat-request__line">It was declined.</p>}
      {held && request.status === 'PENDING' ? <p className="tm-chat-request__line">{held}</p>
        : request.status === 'RESPONDING' ? <p className="tm-chat-request__line">Answered. The agent has not confirmed it yet.</p>
          : more ? <p className="tm-chat-request__line">{more} more after this</p> : null}
      {error ? (
        <div role="alert" className="tm-chat-request__error">
          <p>The answer was not sent. Try again.</p>
          <details><summary className="tm-disclosure__label"><DisclosureChevron />Details</summary><pre>{error}</pre></details>
        </div>
      ) : null}
    </section>
  );
}

interface PartProps {
  request: InteractionRequestRecord;
  worktreePath: string | undefined;
  warnings: readonly string[];
  answer: Action;
  enabled: boolean;
  respond: Respond;
}

function requestTitle(request: InteractionRequestRecord, worktreePath: string | undefined): string {
  switch (request.type) {
    case 'COMMAND_APPROVAL': {
      const command = request.request as AgentCommandApprovalRequest;
      if (command.command) return 'Run this command?';
      const edits = requestedEdits(command).length;
      return edits ? edits === 1 ? 'Change this file?' : 'Change these files?' : command.paths?.length ? 'Allow this for these files?' : 'Allow this?';
    }
    case 'FILE_CHANGE_APPROVAL': {
      const { grantRoot } = request.request as AgentFileChangeApprovalRequest;
      return grantRoot && !isWithinWorktree(grantRoot, worktreePath) ? 'Change files outside the worktree?' : 'Change these files?';
    }
    case 'PERMISSION_APPROVAL': {
      const { permissions } = request.request as AgentPermissionApprovalRequest;
      const writes = Boolean(permissions.fileSystem?.write?.length) || permissions.fileSystem?.entries?.some((entry) => entry.access === 'write');
      return !writes && permissions.network === undefined ? 'Read these files?' : 'Give the agent more access?';
    }
    case 'MCP_ELICITATION':
      return `${(request.request as AgentMcpElicitationRequest).serverName} asks`;
    case 'USER_INPUT': {
      const { questions } = request.request as AgentUserInputRequest;
      return questions.length === 1 ? questions[0]!.question : `${questions.length} questions`;
    }
    default:
      return 'This tool is not available';
  }
}

interface Answers {
  yes?: { label: string; decision: AgentInteractionDecision };
  no?: { label: string; decision: AgentInteractionDecision };
  /** Answers that hold for longer than this once. */
  others: ReadonlyArray<{ id: string; label: string; decision: AgentInteractionDecision }>;
}

/** No with its reason, No, the answers that last longer, and Yes. */
function YesNo({ answers, answer, enabled, respond }: { answers: Answers; answer: Action; enabled: boolean; respond: Respond }) {
  const [because, setBecause] = useState(false);
  const [reason, setReason] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const { yes, no, others } = answers;
  useEffect(() => { if (because) field.current?.focus(); }, [because]);
  if (because && no) {
    const say = () => respond(no.decision, reason.trim() || undefined);
    const leave = () => {
      setBecause(false);
      requestAnimationFrame(() => back.current?.focus());
    };
    return (
      <form className="tm-chat-request__acts" onSubmit={(event) => {
        event.preventDefault();
        if (enabled) void answer.run(say, 'no');
      }}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); leave(); } }}>
        <input ref={field} value={reason} placeholder="Reason" aria-label="Reason" onChange={(event) => setReason(event.target.value)} />
        <button type="button" className="ghost-button button--sm" onClick={leave}>Cancel</button>
        <ActionButton action={answer} step="no" className="outline-button button--sm" label="Send no" disabled={!enabled} onRun={say} />
      </form>
    );
  }
  return (
    <div className="tm-chat-request__acts">
      {others.length ? (
        <ActionMenu className="tm-chat-request__more" align="start" label="More answers" tooltip="More answers" trigger={<Icon name="more" />}
          items={others.map((other) => ({ id: other.id, label: other.label, disabled: !enabled, onSelect: () => void answer.run(() => respond(other.decision), other.id) }))} />
      ) : null}
      <span className="tm-chat-tools__space" />
      {no ? <>
        <button ref={back} type="button" className="outline-button button--sm" disabled={!enabled} onClick={() => setBecause(true)}>{no.label}, because…</button>
        <ActionButton action={answer} step="no" className="outline-button button--sm" label={no.label} disabled={!enabled} onRun={() => respond(no.decision)} />
      </> : null}
      {yes ? <ActionButton action={answer} step="yes" className="primary-button button--sm" label={yes.label} disabled={!enabled} onRun={() => respond(yes.decision)} /> : null}
    </div>
  );
}

function Facts({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode] | undefined> }) {
  const shown = rows.filter((row) => row !== undefined);
  return shown.length ? <dl className="tm-chat-request__facts">{shown.map(([name, value], index) => <div key={`${name}:${index}`}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : null;
}

function Warnings({ warnings }: { warnings: readonly string[] }) {
  return <>{warnings.map((warning) => <p key={warning} className="tm-chat-request__line tm-chat-needs">{warning}</p>)}</>;
}

/** The command, and besides it only what widens what Yes allows: why, paths, a folder outside the worktree, the network. */
function Command({ request: record, worktreePath, warnings, ...parts }: PartProps) {
  const request = record.request as AgentCommandApprovalRequest;
  const command = displayApprovalCommand(request.command);
  // Rules for later runs change this host's configuration, which only its owner may do.
  const configures = serves(useHost().facts, 'updateAppSettings');
  const allows = (action: InteractionRequestRecord['allowedActions'][number]) => record.allowedActions.includes(action);
  const edits = command ? [] : requestedEdits(request);
  // The reason of an edit is its own name for the file.
  const reason = !edits.length && request.reason && request.reason.trim().replace(/^`|`$/gu, '') !== command?.trim()
    ? withoutWorktreePath(request.reason, worktreePath).replaceAll('`', '') : undefined;
  // The task's own folder is no news.
  const paths = [...new Set((request.paths ?? []).filter((path) => path !== worktreePath).map((path) => withoutWorktreePath(path, worktreePath)))].filter((path) => !edits.length && !reason?.includes(path) && !command?.includes(path));
  const outside = request.cwd && !isWithinWorktree(request.cwd, worktreePath) ? request.cwd : undefined;
  const network = request.networkApprovalContext;
  return <>
    {command ? <pre tabIndex={0}>{command}</pre> : null}
    <Edits changes={edits} worktreePath={worktreePath} />
    <Facts rows={[
      reason ? ['Why', reason] : undefined,
      paths.length ? ['Files', <span key="paths" className="tm-mono">{paths.join('\n')}</span>] : undefined,
      outside ? ['Folder', <span key="folder" className="tm-mono" title={outside}>{abbreviateHomePath(outside)}</span>] : undefined,
      network?.host ? ['Network', <span key="network" className="tm-mono">{network.protocol ? `${network.protocol}://${network.host}` : network.host}</span>] : undefined
    ]} />
    <Warnings warnings={warnings} />
    <YesNo {...parts} answers={request.providerOptions !== undefined ? providerAnswers(record, request, configures) : {
      ...(allows('ACCEPT') ? { yes: { label: 'Yes', decision: { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT' } } } : {}),
      ...refusal(record, 'COMMAND_APPROVAL'),
      others: [
        ...(allows('ACCEPT_FOR_SESSION') ? [{ id: 'session', label: 'Yes, in this chat from now on', decision: { interactionType: 'COMMAND_APPROVAL' as const, action: 'ACCEPT_FOR_SESSION' as const } }] : []),
        ...(configures && allows('ACCEPT_EXEC_POLICY_AMENDMENT') && request.proposedExecPolicyAmendment?.length
          ? [{ id: 'always', label: 'Yes, always for commands like this', decision: { interactionType: 'COMMAND_APPROVAL' as const, action: 'ACCEPT_EXEC_POLICY_AMENDMENT' as const, amendment: request.proposedExecPolicyAmendment } }] : []),
        ...(allows('DECLINE_FOR_SESSION') ? [{ id: 'never', label: 'No, in this chat from now on', decision: { interactionType: 'COMMAND_APPROVAL' as const, action: 'DECLINE_FOR_SESSION' as const } }] : [])
      ]
    }} />
  </>;
}

/** An agent's own choices: its one-time yes and its no get the two buttons, and what it remembers stands in the menu with its words. */
function providerAnswers(record: InteractionRequestRecord, request: AgentCommandApprovalRequest, configures: boolean): Answers {
  const options = availableProviderCommandOptions(record, request).filter((option) => configures || !HUB_REFUSED_DECISIONS.has(option.decision.action));
  const yes = options.find((option) => option.action === 'ACCEPT' && !option.providerRemembersChoice);
  const no = options.find((option) => option.action === 'DECLINE' && !option.providerRemembersChoice);
  return {
    ...(yes ? { yes: { label: 'Yes', decision: yes.decision } } : {}),
    ...(no ? { no: { label: 'No', decision: no.decision } } : record.allowedActions.includes('CANCEL') ? { no: { label: 'No', decision: { interactionType: 'COMMAND_APPROVAL', action: 'CANCEL' } } } : {}),
    others: options.filter((option) => option !== yes && option !== no).map((option) => ({ id: option.id, label: option.label, decision: option.decision }))
  };
}

function refusal(record: InteractionRequestRecord, interactionType: 'COMMAND_APPROVAL' | 'FILE_CHANGE_APPROVAL' | 'MCP_ELICITATION'): Pick<Answers, 'no'> {
  const action = record.allowedActions.includes('DECLINE') ? 'DECLINE' : record.allowedActions.includes('CANCEL') ? 'CANCEL' : undefined;
  return action ? { no: { label: 'No', decision: { interactionType, action } as AgentInteractionDecision } } : {};
}

function FileChange({ request: record, worktreePath, warnings, ...parts }: PartProps) {
  const request = record.request as AgentFileChangeApprovalRequest;
  return <>
    <Facts rows={[
      request.reason ? ['Why', withoutWorktreePath(request.reason, worktreePath)] : undefined,
      request.grantRoot ? ['Folder', <span key="folder" className="tm-mono">{withoutWorktreePath(request.grantRoot, worktreePath)}</span>] : undefined
    ]} />
    <Edits changes={request.changes ?? []} worktreePath={worktreePath} />
    <Warnings warnings={warnings} />
    <YesNo {...parts} answers={{
      ...(record.allowedActions.includes('ACCEPT') ? { yes: { label: 'Yes', decision: { interactionType: 'FILE_CHANGE_APPROVAL', action: 'ACCEPT' } } } : {}),
      ...refusal(record, 'FILE_CHANGE_APPROVAL'),
      others: record.allowedActions.includes('ACCEPT_FOR_SESSION')
        ? [{ id: 'session', label: 'Yes, in this chat from now on', decision: { interactionType: 'FILE_CHANGE_APPROVAL', action: 'ACCEPT_FOR_SESSION' } }] : []
    }} />
  </>;
}

/** The files to change, each with its lines; those of a single one stand open. */
function Edits({ changes, worktreePath }: { changes: ReadonlyArray<{ path: string; diff: string }>; worktreePath: string | undefined }) {
  return <>{changes.map((change, index) => (
    <details key={`${index}:${change.path}`} open={changes.length === 1}>
      <summary className="tm-disclosure__label"><DisclosureChevron /><span className="tm-mono">{withoutWorktreePath(change.path, worktreePath)}</span></summary>
      <pre tabIndex={0}>{change.diff}</pre>
    </details>
  ))}</>;
}

function Access({ request: record, warnings, ...parts }: PartProps) {
  const request = record.request as AgentPermissionApprovalRequest;
  const files = request.permissions.fileSystem;
  const entries = [
    ...(files?.read ?? []).map((path) => ({ path, access: 'Read' })),
    ...(files?.write ?? []).map((path) => ({ path, access: 'Write' })),
    ...(files?.entries ?? []).map((entry) => ({
      path: isObject(entry.path) && entry.path.type === 'path' && typeof entry.path.path === 'string' ? entry.path.path : JSON.stringify(entry.path),
      access: entry.access === 'read' ? 'Read' : entry.access === 'write' ? 'Write' : 'No access'
    }))
  ].filter((entry, index, all) => all.findIndex((other) => other.path === entry.path && other.access === entry.access) === index);
  const permissions = request.permissions;
  return <>
    <Facts rows={[
      request.reason ? ['Why', request.reason] : undefined,
      ...entries.map(({ path, access }) => [access, (
        <span key={path} className="tm-mono" title={path}>{path === request.cwd ? 'Worktree' : path.startsWith(`${request.cwd}/`) ? path.slice(request.cwd.length + 1) : abbreviateHomePath(path)}</span>
      )] as const),
      permissions.network?.enabled !== undefined ? ['Network', permissions.network.enabled ? 'On' : 'Off'] : undefined
    ]} />
    <Warnings warnings={warnings} />
    <YesNo {...parts} answers={{
      ...(record.allowedActions.includes('GRANT_TURN') ? { yes: { label: 'Yes', decision: { interactionType: 'PERMISSION_APPROVAL', action: 'GRANT_TURN', permissions } } } : {}),
      ...(record.allowedActions.includes('DECLINE') ? { no: { label: 'No', decision: { interactionType: 'PERMISSION_APPROVAL', action: 'DECLINE' } } } : {}),
      others: record.allowedActions.includes('GRANT_SESSION')
        ? [{ id: 'session', label: 'Yes, in this chat from now on', decision: { interactionType: 'PERMISSION_APPROVAL', action: 'GRANT_SESSION', permissions } }] : []
    }} />
  </>;
}

/** What one of the agent's tools asks for: a form by its schema, or an address to open. */
function ToolForm({ request: record, warnings, ...parts }: PartProps) {
  const request = record.request as AgentMcpElicitationRequest;
  const [values, setValues] = useState<Record<string, FormValue>>({});
  const schema = request.mode === 'form' ? request.requestedSchema : undefined;
  return <>
    <p className="tm-chat-request__line">{request.message}</p>
    {request.mode === 'url' ? <Facts rows={[['Address', <span key="url" className="tm-mono">{request.url}</span>]]} /> : null}
    {schema ? <SchemaForm schema={schema} values={values} disabled={!parts.enabled} onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))} /> : null}
    <Warnings warnings={warnings} />
    <YesNo {...parts} answers={{
      ...(record.allowedActions.includes('ACCEPT')
        ? { yes: { label: schema ? 'Send' : 'Yes', decision: { interactionType: 'MCP_ELICITATION', action: 'ACCEPT', content: schema ? schemaContent(schema, values) : null } } } : {}),
      ...refusal(record, 'MCP_ELICITATION'),
      others: []
    }} />
  </>;
}

type FormValue = string | boolean | string[];

function SchemaForm({ schema, values, disabled, onChange }: {
  schema: { [key: string]: AgentJsonValue }; values: Record<string, FormValue>; disabled: boolean; onChange(key: string, value: FormValue): void;
}) {
  return <div className="tm-chat-request__form">{Object.entries(isObject(schema.properties) ? schema.properties : {}).map(([key, described]) => {
    const field = isObject(described) ? described : {};
    const label = typeof field.title === 'string' ? field.title : key;
    if (field.type === 'boolean') {
      return <label key={key} className="tm-chat-request__check"><input type="checkbox" disabled={disabled} checked={Boolean(values[key])} onChange={(event) => onChange(key, event.target.checked)} /><span>{label}</span></label>;
    }
    const options = enumValues(field);
    const many = field.type === 'array' && Boolean(options);
    const value = values[key];
    if (many) {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <fieldset className="field" key={key} disabled={disabled}>
          <legend>{label}</legend>
          {options!.map((option) => <label key={option} className="tm-chat-request__check">
            <input type="checkbox" checked={chosen.includes(option)} onChange={(event) => onChange(key, options!.filter((item) => (item === option ? event.target.checked : chosen.includes(item))))} /><span>{option}</span>
          </label>)}
          {typeof field.description === 'string' ? <small>{field.description}</small> : null}
        </fieldset>
      );
    }
    return (
      <label className="field" key={key}>
        <span>{label}</span>
        {options ? (
          <Select label={label} fills disabled={disabled} value={String(value ?? '')} options={options.map((option) => ({ value: option, label: option }))} onChange={(next) => onChange(key, next)} />
        ) : (
          <input type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'} disabled={disabled} value={String(value ?? '')} onChange={(event) => onChange(key, event.target.value)} />
        )}
        {typeof field.description === 'string' ? <small>{field.description}</small> : null}
      </label>
    );
  })}</div>;
}

function schemaContent(schema: { [key: string]: AgentJsonValue }, values: Record<string, FormValue>): AgentJsonValue {
  const properties = isObject(schema.properties) ? schema.properties : {};
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    const field = isObject(properties[key]) ? properties[key] : {};
    return [key, typeof value === 'string' && (field.type === 'number' || field.type === 'integer') ? Number(value) : value];
  }));
}

function enumValues(schema: { [key: string]: AgentJsonValue }): string[] | undefined {
  if (Array.isArray(schema.enum)) return schema.enum.filter((value): value is string => typeof value === 'string');
  const alternatives = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined;
  if (alternatives) return alternatives.filter(isObject).map((value) => value.const).filter((value): value is string => typeof value === 'string');
  return isObject(schema.items) ? enumValues(schema.items) : undefined;
}

function isObject(value: AgentJsonValue | undefined): value is { [key: string]: AgentJsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Question = AgentUserInputRequest['questions'][number];
interface QuestionAnswer { selected: string[]; other: string }

/** One question with one choice is answered by the press. Several, or several choices, are filled in and sent together. */
function Questions({ request: record, answer, enabled, respond, card, agentDecides }: Omit<PartProps, 'warnings'> & { card: React.RefObject<HTMLElement | null>; agentDecides: boolean }) {
  const { questions } = record.request as AgentUserInputRequest;
  const [given, setGiven] = useState<Record<string, QuestionAnswer>>({});
  const only = questions.length === 1 ? questions[0]! : undefined;
  const quick = only?.options?.length && !only.allowsMultiple ? only.options : undefined;
  const reply = (answers: Record<string, string[]>) => respond({ interactionType: 'USER_INPUT', action: 'ANSWER', answers });
  const choose = (label: string) => void answer.run(() => reply({ [only!.id]: [label] }), label);
  useEffect(() => {
    if (!quick || !enabled) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const index = Number(event.key) - 1;
      if (!(IS_MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey || !quick[index] || index >= QUICK_KEYS) return;
      // The card of the chat the person is in, where two chats stand side by side.
      const chat = card.current?.closest('.tm-chat');
      if (chat && document.activeElement !== document.body && !chat.contains(document.activeElement)) return;
      event.preventDefault();
      choose(quick[index]!.label);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  if (!record.allowedActions.includes('ANSWER')) return null;
  if (quick) {
    return <>{quick.map((option, index) => (
      <button key={option.label} type="button" className="tm-chat-choice" disabled={!enabled} onClick={() => choose(option.label)}>
        <span><span>{option.label}</span>{option.description ? <small>{option.description}</small> : null}</span>
        {index < QUICK_KEYS ? <kbd aria-hidden="true">{shortcut(String(index + 1))}</kbd> : null}
      </button>
    ))}
    {agentDecides && only!.isOther ? <button type="button" className="tm-chat-choice" disabled={!enabled} onClick={() => choose('Decide for me')}><span>Decide for me</span></button> : null}</>;
  }
  // One open question without choices is answered in the field below.
  if (only && !only.options?.length) return null;
  const answers = Object.fromEntries(questions.map((question) => [question.id, answerOf(given[question.id])]));
  const missing = questions.filter((question) => !answers[question.id]!.length);
  const decides = agentDecides && missing.length > 0 && missing.every((question) => question.isOther && question.options?.length);
  return <>
    <div className="tm-chat-request__form">{questions.map((question) => (
      <QuestionField key={question.id} question={question} titled={!only} value={given[question.id] ?? { selected: [], other: '' }} disabled={!enabled}
        onChange={(value) => setGiven((current) => ({ ...current, [question.id]: value }))} />
    ))}</div>
    <div className="tm-chat-request__acts">
      {missing.length && !only ? <span className="tm-chat-request__line">{questions.length - missing.length} of {questions.length} answered</span> : null}
      <span className="tm-chat-tools__space" />
      {decides ? (
        <ActionButton action={answer} step="agent" className="outline-button button--sm" disabled={!enabled} label={missing.length < questions.length ? 'Decide the rest' : 'Decide for me'}
          onRun={() => reply(Object.fromEntries(questions.map((question) => [question.id, answers[question.id]!.length ? answers[question.id]! : ['Decide for me']])))} />
      ) : null}
      <ActionButton action={answer} step="answer" className="primary-button button--sm" label="Answer" disabled={!enabled || missing.length > 0} onRun={() => reply(answers)} />
    </div>
  </>;
}

function answerOf(value: QuestionAnswer | undefined): string[] {
  return value ? [...value.selected, ...(value.other.trim() ? [value.other.trim()] : [])] : [];
}

function QuestionField({ question, titled, value, disabled, onChange }: {
  question: Question; titled: boolean; value: QuestionAnswer; disabled: boolean; onChange(value: QuestionAnswer): void;
}) {
  const kind = question.allowsMultiple ? 'checkbox' : 'radio';
  const other = (
    <textarea rows={1} className="tm-chat-request__other" placeholder={question.options?.length ? 'Something else' : 'Your answer'} aria-label={question.options?.length ? `${question.question} Something else` : question.question}
      disabled={disabled} value={value.other} onChange={(event) => onChange({ selected: question.allowsMultiple || !event.target.value.trim() ? value.selected : [], other: event.target.value })} />
  );
  return (
    <fieldset className="tm-chat-question">
      <legend className={titled ? undefined : 'tm-visually-hidden'}>{question.question}</legend>
      {question.options?.map((option) => (
        <label key={option.label} className="tm-chat-choice">
          <input type={kind} name={question.id} disabled={disabled} checked={value.selected.includes(option.label)}
            onChange={(event) => onChange(question.allowsMultiple
              ? { ...value, selected: event.target.checked ? [...value.selected, option.label] : value.selected.filter((label) => label !== option.label) }
              : { selected: [option.label], other: '' })} />
          <span><span>{option.label}</span>{option.description ? <small>{option.description}</small> : null}</span>
        </label>
      ))}
      {!question.options?.length || question.isOther ? other : null}
    </fieldset>
  );
}

/** What the agent waits for, the oldest first: the card shows the first, and words in the field answer no other. */
function openRequests(requests: readonly InteractionRequestRecord[]): InteractionRequestRecord[] {
  return requests.filter((request) => ['PENDING', 'RESPONDING'].includes(request.status)).sort((left, right) => left.requestedAt.localeCompare(right.requestedAt));
}

/** The one open question that words in the field answer, where the chat's agent asks one. */
export function questionInField(requests: readonly InteractionRequestRecord[]): { request: InteractionRequestRecord; decision(text: string): AgentInteractionDecision } | undefined {
  const request = openRequests(requests)[0];
  if (request?.status !== 'PENDING' || request.type !== 'USER_INPUT' || !request.allowedActions.includes('ANSWER')) return undefined;
  const { questions } = request.request as AgentUserInputRequest;
  const only = questions.length === 1 ? questions[0]! : undefined;
  if (!only || only.allowsMultiple || (only.options?.length && !only.isOther)) return undefined;
  return { request, decision: (text) => ({ interactionType: 'USER_INPUT', action: 'ANSWER', answers: { [only.id]: [text] } }) };
}
