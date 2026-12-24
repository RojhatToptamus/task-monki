import { createContext, useContext, useEffect, useId, useMemo, useState } from 'react';
import { ChoiceMark } from './ChoiceMark';
import type {
  AgentCommandApprovalRequest,
  AgentFileChangeApprovalRequest,
  AgentInteractionDecision,
  AgentJsonValue,
  AgentMcpElicitationRequest,
  AgentPermissionApprovalRequest,
  AgentSessionRecord,
  AgentUserInputRequest,
  InteractionRequestRecord
} from '../../shared/contracts';
import { HUB_REFUSED_DECISIONS } from '../../shared/host/operations/remoteInputs';
import { availableProviderCommandOptions } from '../model/agentPermissions';
import { serves } from '../api/hostClient';
import { useHost } from './hostContext';
import { displayApprovalCommand, isWithinWorktree, withoutWorktreePath } from '../model/approvalCommand';
import { StructuredData } from './display';
import { StatusGlyph } from './StatusBadge';
import { DisclosureChevron } from './DisclosureChevron';
import { UserInputSummary } from './UserInputSummary';
import { ActionButton, useAction, type Action } from './useAction';

interface InteractionPanelProps {
  interactions: InteractionRequestRecord[];
  sessions: AgentSessionRecord[];
  offerAgentDecision?: boolean;
  /** Why an answer cannot be sent now, as when the runner that takes it is offline: the answers wait. */
  unavailable?: string;
  /**
   * Read, not answered, here, as by a teammate who does not drive: the card shows as its driver
   * sees it, without its steps, and this line, such as "Waiting for Dana Kim", stands in their place.
   */
  readOnly?: string;
  onRespond(
    interaction: InteractionRequestRecord,
    decision: AgentInteractionDecision
  ): Promise<void>;
}

export function InteractionPanel({
  interactions,
  sessions,
  offerAgentDecision = false,
  unavailable,
  readOnly,
  onRespond
}: InteractionPanelProps) {
  const activeInteractions = useMemo(
    () =>
      interactions
        .filter((interaction) =>
          ['PENDING', 'RESPONDING'].includes(interaction.status)
        )
        .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)),
    [interactions]
  );
  const active = activeInteractions[0];
  const activeCount = activeInteractions.length;
  const sourceSession = active
    ? sessions.find((session) => session.id === active.sessionId)
    : undefined;

  if (!active) {
    return null;
  }

  const commandApproval = active.type === 'COMMAND_APPROVAL';
  const userInput = active.type === 'USER_INPUT';

  return (
    <section
      className={`interaction-card ${commandApproval ? 'interaction-card--command' : userInput ? 'interaction-card--question' : ''}`}
      id="action-required"
      aria-live={userInput ? undefined : 'polite'}
    >
      <header className="interaction-card__header">
        {/* Read only, the request waits on someone else: no mark asks the reader to act. */}
        {userInput ? <h3>Question{(active.request as AgentUserInputRequest).questions.length > 1 ? 's' : ''}</h3> : commandApproval || readOnly !== undefined ? (
          <h3>
            {readOnly === undefined ? <StatusGlyph kind="waiting" /> : null}
            {interactionTitle(active)}
          </h3>
        ) : (
          <div>
            <span className="interaction-card__eyebrow">
              <StatusGlyph kind="waiting" />
              Action required
            </span>
            <h3>{interactionTitle(active)}</h3>
          </div>
        )}
        {userInput ? null : commandApproval ? (
          activeCount > 1 ? (
            <span className="interaction-card__waiting">{activeCount} pending</span>
          ) : null
        ) : (
          <InteractionWaiting requestedAt={active.requestedAt} count={activeCount} />
        )}
      </header>
      <InteractionBody
        key={active.id}
        interaction={active}
        sourceSession={sourceSession}
        offerAgentDecision={offerAgentDecision}
        unavailable={unavailable}
        readOnly={readOnly}
        onRespond={onRespond}
      />
    </section>
  );
}

function InteractionBody({
  interaction,
  sourceSession,
  offerAgentDecision,
  unavailable,
  readOnly,
  onRespond
}: {
  interaction: InteractionRequestRecord;
  sourceSession?: AgentSessionRecord;
  offerAgentDecision: boolean;
  unavailable: string | undefined;
  readOnly: string | undefined;
  onRespond: InteractionPanelProps['onRespond'];
}) {
  const answer = useAction();
  const [formValues, setFormValues] = useState<Record<string, FormValue>>({});

  const heldId = useId();
  const respond = async (decision: AgentInteractionDecision) => {
    if (unavailable || readOnly !== undefined || interaction.status !== 'PENDING') {
      return;
    }
    await onRespond(interaction, decision);
  };

  const disabled = Boolean(answer.running) || interaction.status !== 'PENDING' || readOnly !== undefined;
  const error = answer.error?.message;
  // Read only, the steps are gone, and what they wait on is said while the request does.
  const held = readOnly !== undefined ? { id: heldId, reason: interaction.status === 'PENDING' ? readOnly : '', readOnly: true }
    : unavailable && interaction.status === 'PENDING' ? { id: heldId, reason: unavailable } : undefined;

  return (
    <ActionsHeld.Provider value={held}>
    <Answer.Provider value={answer}>
      {interaction.type === 'COMMAND_APPROVAL' || (interaction.type === 'USER_INPUT' && hasAction(interaction, 'ANSWER'))
        ? null
        : interaction.policyWarnings.map((warning) => (
            <p className="interaction-card__warning" key={warning}>
              {warning}
            </p>
          ))}
      {interaction.type === 'COMMAND_APPROVAL' ? (
        <CommandRequest
          interaction={interaction}
          disabled={disabled}
          worktreePath={sourceSession?.worktreePath}
          onRespond={respond}
        />
      ) : interaction.type === 'FILE_CHANGE_APPROVAL' ? (
        <FileChangeRequest
          interaction={interaction}
          disabled={disabled}
          onRespond={respond}
        />
      ) : interaction.type === 'PERMISSION_APPROVAL' ? (
        <PermissionRequest
          interaction={interaction}
          disabled={disabled}
          onRespond={respond}
        />
      ) : interaction.type === 'MCP_ELICITATION' ? (
        <McpRequest
          interaction={interaction}
          disabled={disabled}
          formValues={formValues}
          setFormValues={setFormValues}
          onRespond={respond}
        />
      ) : interaction.type === 'USER_INPUT' ? (
        interaction.status === 'RESPONDING' && interaction.decision ? <UserInputSummary interaction={interaction} /> :
        <UserInputRequest
          interaction={interaction}
          disabled={disabled}
          formValues={formValues}
          setFormValues={setFormValues}
          offerAgentDecision={offerAgentDecision}
          onRespond={respond}
        />
      ) : (
        <p className="muted">This dynamic client tool was rejected automatically.</p>
      )}
      {interaction.type === 'COMMAND_APPROVAL' || interaction.type === 'USER_INPUT' ? null : (
        <InteractionTechnicalDetails
          interaction={interaction}
          sourceSession={sourceSession}
        />
      )}
      {interaction.status === 'RESPONDING' && interaction.type !== 'USER_INPUT' ? (
        <p className="muted">
          {readOnly === undefined ? 'Decision sent. Waiting for provider confirmation…' : 'Answered. Waiting for the agent to confirm.'}
        </p>
      ) : null}
      {error ? (
        <div className="interaction-card__error">
          <p className="form-error" role="alert">The response could not be sent. Try again.</p>
          <details className="tm-raw">
            <summary className="tm-disclosure__label"><DisclosureChevron />Error details</summary>
            <pre>{error}</pre>
          </details>
        </div>
      ) : null}
    </Answer.Provider>
    </ActionsHeld.Provider>
  );
}

function InteractionWaiting({ requestedAt, count }: { requestedAt: string; count: number }) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <span className="interaction-card__waiting">
      Waiting {formatElapsed(now - Date.parse(requestedAt))}
      {count > 1 ? <span className="interaction-card__pending">{count} pending</span> : null}
    </span>
  );
}

function CommandRequest({
  interaction,
  disabled,
  worktreePath,
  onRespond
}: InteractionSectionProps & { worktreePath?: string }) {
  const held = useContext(ActionsHeld);
  const request = interaction.request as AgentCommandApprovalRequest;
  const displayCommand = displayApprovalCommand(request.command);
  // A policy amendment changes the host's own configuration, its owner's (HOST_CONFIG): a runner's is
  // its operator's, so a driver answering through the hub is not offered one.
  const configures = serves(useHost().facts, 'updateAppSettings');
  const providerOptions = availableProviderCommandOptions(interaction, request)
    .filter((option) => configures || !HUB_REFUSED_DECISIONS.has(option.decision.action));
  const providerNativeRequest = request.providerOptions !== undefined;
  const canRememberCommand =
    configures &&
    hasAction(interaction, 'ACCEPT_EXEC_POLICY_AMENDMENT') &&
    Boolean(request.proposedExecPolicyAmendment?.length);
  const canAllowForSession = hasAction(interaction, 'ACCEPT_FOR_SESSION');
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const useAlwaysAllow = alwaysAllow && canRememberCommand;

  useEffect(() => {
    setAlwaysAllow(false);
  }, [interaction.id]);

  const submitPersistentChoice = () => {
    if (useAlwaysAllow) {
      return onRespond({
        interactionType: 'COMMAND_APPROVAL',
        action: 'ACCEPT_EXEC_POLICY_AMENDMENT',
        amendment: request.proposedExecPolicyAmendment ?? []
      });
    }
    if (canAllowForSession) {
      return onRespond({
        interactionType: 'COMMAND_APPROVAL',
        action: 'ACCEPT_FOR_SESSION'
      });
    }
    return onRespond({
      interactionType: 'COMMAND_APPROVAL',
      action: 'ACCEPT_EXEC_POLICY_AMENDMENT',
      amendment: request.proposedExecPolicyAmendment ?? []
    });
  };

  return (
    <>
      <CommandContext
        request={request}
        displayCommand={displayCommand}
        worktreePath={worktreePath}
        providerNative={providerNativeRequest}
      />
      {displayCommand ? (
        <pre className="interaction-command">
          <code>{displayCommand}</code>
        </pre>
      ) : null}
      {interaction.policyWarnings.map((warning) => (
        <p className="interaction-card__warning" key={warning}>
          {warning}
        </p>
      ))}
      <div className="interaction-command__footer">
        {!providerNativeRequest && canRememberCommand && canAllowForSession && !held?.readOnly ? (
          <label className="interaction-remember">
            <input
              type="checkbox"
              checked={alwaysAllow}
              disabled={disabled}
              onChange={(event) => setAlwaysAllow(event.target.checked)}
            />
            <span>Always allow matching commands</span>
          </label>
        ) : (
          <span />
        )}
        <div className="interaction-actions interaction-actions--command">
          <HeldReason />
          {providerNativeRequest ? (
            <>
              {/* The agent's own No answers the request; the composer's Stop ends the turn. */}
              {hasAction(interaction, 'CANCEL') && !providerOptions.some((option) => option.action === 'DECLINE') ? (
                <AnswerButton
                  label="Cancel request"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() =>
                    onRespond({
                      interactionType: 'COMMAND_APPROVAL',
                      action: 'CANCEL'
                    })
                  }
                />
              ) : null}
              {providerOptionsInOrder(providerOptions).map((option) => (
                <AnswerButton
                  key={option.id}
                  label={option.label}
                  variant={
                    option.action === 'ACCEPT' && !option.providerRemembersChoice
                      ? 'primary'
                      : 'secondary'
                  }
                  disabled={disabled}
                  onClick={() => onRespond(option.decision)}
                />
              ))}
            </>
          ) : (
            <>
              <RejectButtons
                interaction={interaction}
                interactionType="COMMAND_APPROVAL"
                disabled={disabled}
                declineLabel="Deny"
                showCancel={false}
                onRespond={onRespond}
              />
              {canAllowForSession || canRememberCommand ? (
                <AnswerButton
                  label={
                    useAlwaysAllow || !canAllowForSession
                      ? 'Always allow'
                      : 'Allow for session'
                  }
                  variant="secondary"
                  disabled={disabled}
                  onClick={submitPersistentChoice}
                />
              ) : null}
              {hasAction(interaction, 'ACCEPT') ? (
                <AnswerButton
                  label="Allow once"
                  disabled={disabled}
                  onClick={() =>
                    onRespond({
                      interactionType: 'COMMAND_APPROVAL',
                      action: 'ACCEPT'
                    })
                  }
                />
              ) : null}
            </>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Everything besides the command that the decision approves. A provider-native
 * request also states its reason; any request shows the network host, extra
 * paths, and a working directory outside the task worktree, because those widen
 * what "Allow" grants. A directory inside the worktree was already checked by
 * policy and stays out of the way.
 */
function CommandContext({
  request,
  displayCommand,
  worktreePath,
  providerNative
}: {
  request: AgentCommandApprovalRequest;
  displayCommand?: string;
  worktreePath?: string;
  providerNative: boolean;
}) {
  const network = formatProviderNetworkContext(request.networkApprovalContext);
  const given = providerNative ? providerReason(request.reason, displayCommand) : undefined;
  const reason = given && withoutWorktreePath(given, worktreePath).replaceAll('`', '');
  // A reason that names every path says them already.
  const paths = (request.paths ?? []).map((path) => withoutWorktreePath(path, worktreePath)).filter((path) => !reason?.includes(path));
  const cwd = request.cwd && (providerNative || !isWithinWorktree(request.cwd, worktreePath)) ? request.cwd : undefined;
  const hasDetails =
    Boolean(reason) ||
    paths.length > 0 ||
    Boolean(cwd) ||
    Boolean(network);

  if (!hasDetails) {
    return null;
  }

  return (
    <dl className="interaction-details">
      {reason ? (
        <>
          <dt>Reason</dt>
          <dd>{reason}</dd>
        </>
      ) : null}
      {paths.length ? (
        <>
          <dt>Paths</dt>
          <dd><pre>{paths.join('\n')}</pre></dd>
        </>
      ) : null}
      {cwd ? (
        <>
          <dt>Working directory</dt>
          <dd><code>{cwd}</code></dd>
        </>
      ) : null}
      {network ? (
        <>
          <dt>Network</dt>
          <dd><code>{network}</code></dd>
        </>
      ) : null}
    </dl>
  );
}

function providerReason(
  reason: string | undefined,
  displayCommand: string | undefined
): string | undefined {
  if (!reason) return undefined;
  const normalize = (value: string) => value.trim().replace(/^`|`$/gu, '');
  return displayCommand && normalize(reason) === normalize(displayCommand)
    ? undefined
    : reason;
}

function FileChangeRequest({
  interaction,
  disabled,
  onRespond
}: InteractionSectionProps) {
  const request = interaction.request as AgentFileChangeApprovalRequest;
  return (
    <>
      <dl className="interaction-details">
        <dt>Reason</dt>
        <dd>{request.reason ?? 'Agent requested permission to apply file changes.'}</dd>
        {request.grantRoot ? (
          <>
            <dt>Requested root</dt>
            <dd>{request.grantRoot}</dd>
          </>
        ) : null}
        {request.changes?.length ? (
          <>
            <dt>Proposed changes</dt>
            <dd className="interaction-change-list">
              {request.changes.map((change) => (
                <details key={`${change.kind}:${change.path}`}>
                  <summary>
                    <span className="tm-disclosure__label">
                      <DisclosureChevron />
                      {change.kind}: {change.path}
                    </span>
                  </summary>
                  <pre>{change.diff}</pre>
                </details>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
      <div className="interaction-actions">
        <HeldReason />
        <RejectButtons
          interaction={interaction}
          interactionType="FILE_CHANGE_APPROVAL"
          disabled={disabled}
          onRespond={onRespond}
        />
        {hasAction(interaction, 'ACCEPT_FOR_SESSION') ? (
          <AnswerButton
            label="Allow root for session"
            variant="secondary"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'FILE_CHANGE_APPROVAL',
                action: 'ACCEPT_FOR_SESSION'
              })
            }
          />
        ) : null}
        {hasAction(interaction, 'ACCEPT') ? (
          <AnswerButton
            label="Apply once"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'FILE_CHANGE_APPROVAL',
                action: 'ACCEPT'
              })
            }
          />
        ) : null}
      </div>
    </>
  );
}

function PermissionRequest({
  interaction,
  disabled,
  onRespond
}: InteractionSectionProps) {
  const request = interaction.request as AgentPermissionApprovalRequest;
  const files = request.permissions.fileSystem;
  const paths = [
    ...(files?.read ?? []).map((path) => ({ path, access: 'Read files' })),
    ...(files?.write ?? []).map((path) => ({ path, access: 'Write files' })),
    ...(files?.entries ?? []).map((entry) => ({
      path: isObject(entry.path) && entry.path.type === 'path' && typeof entry.path.path === 'string'
        ? entry.path.path : JSON.stringify(entry.path),
      access: entry.access === 'read' ? 'Read files' : entry.access === 'write' ? 'Write files' : 'Deny access'
    }))
  ].filter((entry, index, entries) =>
    entries.findIndex((candidate) => candidate.path === entry.path && candidate.access === entry.access) === index);
  return (
    <>
      {request.reason ? <p className="interaction-card__reason">{request.reason}</p> : null}
      <dl className="interaction-details interaction-details--permissions">
        {paths.map((entry, index) => {
          const displayPath = entry.path === request.cwd
            ? 'Worktree'
            : entry.path.startsWith(`${request.cwd}/`)
              ? entry.path.slice(request.cwd.length + 1)
              : entry.path;
          return (
            <div className="interaction-permission" key={index}>
              <dt>{entry.access}</dt>
              <dd><code title={entry.path}>{displayPath}</code></dd>
            </div>
          );
        })}
        {request.permissions.network?.enabled !== undefined ? (
          <>
            <dt>Network</dt>
            <dd>{request.permissions.network.enabled ? 'Allow access' : 'No access'}</dd>
          </>
        ) : null}
      </dl>
      <div className="interaction-actions">
        <HeldReason />
        {hasAction(interaction, 'DECLINE') ? (
          <AnswerButton
            label="Decline"
            variant="secondary"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'PERMISSION_APPROVAL',
                action: 'DECLINE'
              })
            }
          />
        ) : null}
        {hasAction(interaction, 'GRANT_SESSION') ? (
          <AnswerButton
            label="Grant for session"
            variant="secondary"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'PERMISSION_APPROVAL',
                action: 'GRANT_SESSION',
                permissions: request.permissions
              })
            }
          />
        ) : null}
        {hasAction(interaction, 'GRANT_TURN') ? (
          <AnswerButton
            label="Grant for turn"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'PERMISSION_APPROVAL',
                action: 'GRANT_TURN',
                permissions: request.permissions
              })
            }
          />
        ) : null}
      </div>
    </>
  );
}

function McpRequest({
  interaction,
  disabled,
  formValues,
  setFormValues,
  onRespond
}: InteractionSectionProps & FormStateProps) {
  const request = interaction.request as AgentMcpElicitationRequest;
  const content =
    request.mode === 'form'
      ? buildMcpContent(request.requestedSchema, formValues)
      : null;
  return (
    <>
      <dl className="interaction-details">
        <dt>MCP server</dt>
        <dd>{request.serverName}</dd>
        <dt>Message</dt>
        <dd>{request.message}</dd>
        {request.mode === 'url' ? (
          <>
            <dt>URL</dt>
            <dd>
              <code>{request.url}</code>
            </dd>
          </>
        ) : null}
        {request.metadata ? (
          <>
            <dt>Metadata</dt>
            <dd>
              <StructuredData value={request.metadata} />
            </dd>
          </>
        ) : null}
      </dl>
      {request.mode === 'form' ? (
        <McpForm
          schema={request.requestedSchema}
          values={formValues}
          setValues={setFormValues}
          disabled={disabled}
        />
      ) : null}
      <div className="interaction-actions">
        <HeldReason />
        <RejectButtons
          interaction={interaction}
          interactionType="MCP_ELICITATION"
          disabled={disabled}
          onRespond={onRespond}
        />
        {hasAction(interaction, 'ACCEPT') ? (
          <AnswerButton
            label="Accept"
            disabled={disabled}
            onClick={() =>
              onRespond({
                interactionType: 'MCP_ELICITATION',
                action: 'ACCEPT',
                content
              })
            }
          />
        ) : null}
      </div>
    </>
  );
}

function UserInputRequest({
  interaction,
  disabled,
  formValues,
  setFormValues,
  offerAgentDecision,
  onRespond
}: InteractionSectionProps & FormStateProps & { offerAgentDecision: boolean }) {
  const held = useContext(ActionsHeld);
  const request = interaction.request as AgentUserInputRequest;
  const answers = Object.fromEntries(
    request.questions.map((question) => [
      question.id,
      userInputAnswers(question, formValues[question.id]).filter((answer) => answer.trim())
    ])
  );
  const canSubmit = Object.values(answers).every(
    (values) => values.length > 0 && values.every((value) => value.trim())
  );
  const unanswered = request.questions.filter((question) => !answers[question.id]?.some((answer) => answer.trim()));
  const canDelegate = offerAgentDecision && unanswered.length > 0 && unanswered.every(
    (question) => question.isOther && Boolean(question.options?.length)
  );
  return (
    <>
      <div className="interaction-form">
        {request.questions.map((question) => (
          <UserInputQuestion
            key={question.id}
            question={question}
            value={formValues[question.id]}
            disabled={disabled}
            onChange={(value) =>
              setFormValues((current) => ({
                ...current,
                [question.id]: value
              }))
            }
          />
        ))}
      </div>
      {hasAction(interaction, 'ANSWER') ? (
        <div className="interaction-actions">
          <HeldReason />
          {request.questions.length > 1 && !canSubmit && !held ? (
            <span className="interaction-actions__hint">
              {request.questions.length - unanswered.length} of {request.questions.length} answered
            </span>
          ) : null}
          {canDelegate ? (
            <AnswerButton
              label={unanswered.length < request.questions.length ? 'Decide the rest' : 'Decide for me'}
              variant="secondary"
              disabled={disabled}
              onClick={() =>
                onRespond({
                  interactionType: 'USER_INPUT',
                  action: 'ANSWER',
                  answers: Object.fromEntries(
                    request.questions.map((question) => [
                      question.id,
                      unanswered.includes(question) ? ['Decide for me'] : answers[question.id]
                    ])
                  )
                })
              }
            />
          ) : null}
          <AnswerButton
            label="Submit answers"
            busyLabel="Sending…"
            disabled={disabled || !canSubmit}
            onClick={() =>
              onRespond({
                interactionType: 'USER_INPUT',
                action: 'ANSWER',
                answers
              })
            }
          />
        </div>
      ) : null}
    </>
  );
}

function UserInputQuestion({
  question,
  value,
  disabled,
  onChange
}: {
  question: AgentUserInputRequest['questions'][number];
  value: FormValue | undefined;
  disabled: boolean;
  onChange(value: FormValue): void;
}) {
  if (!question.options?.length) {
    return (
      <label className="field interaction-question">
        <span>{question.question}</span>
        <textarea
          className="interaction-question__input"
          rows={1}
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    );
  }

  const choice = userInputChoiceValue(value);
  const inputType = question.allowsMultiple ? 'checkbox' : 'radio';
  const chooseOption = (label: string, checked: boolean) => {
    const selected = question.allowsMultiple
      ? checked
        ? [...choice.selected, label]
        : choice.selected.filter((candidate) => candidate !== label)
      : checked
        ? [label]
        : [];
    onChange({
      ...choice,
      selected,
      customSelected: question.allowsMultiple ? choice.customSelected : false
    });
  };
  const chooseCustom = (checked: boolean) => {
    onChange({
      ...choice,
      selected: question.allowsMultiple ? choice.selected : [],
      customSelected: checked
    });
  };

  return (
    <fieldset className="interaction-question">
      <legend>{question.question}</legend>
      {question.allowsMultiple ? <p className="interaction-question__prompt">Choose all that apply.</p> : null}
      <div className="interaction-choice-list">
        {question.options.map((option, index) => (
          <label className="interaction-choice" key={`${index}:${option.label}`}>
            <input
              className="tm-visually-hidden"
              type={inputType}
              name={question.id}
              disabled={disabled}
              checked={choice.selected.includes(option.label)}
              onChange={(event) => chooseOption(option.label, event.target.checked)}
            />
            <ChoiceMark kind={inputType} />
            <span className="interaction-choice__text">
              <strong>{option.label}</strong>
              {option.description ? <small>{option.description}</small> : null}
            </span>
          </label>
        ))}
        {question.isOther ? (
          <div className="interaction-choice-custom">
            <label className="interaction-choice">
              <input
                className="tm-visually-hidden"
                type={inputType}
                name={question.id}
                disabled={disabled}
                checked={choice.customSelected}
                onChange={(event) => chooseCustom(event.target.checked)}
              />
              <ChoiceMark kind={inputType} />
              <span className="interaction-choice__text"><strong>Other</strong></span>
            </label>
            {choice.customSelected ? <textarea
              className="interaction-question__input"
              rows={1}
              placeholder="Your answer"
              aria-label={`${question.header} other answer`}
              disabled={disabled}
              value={choice.custom}
              onChange={(event) => onChange({ ...choice, custom: event.target.value })}
            /> : null}
          </div>
        ) : null}
      </div>
    </fieldset>
  );
}

function userInputAnswers(
  question: AgentUserInputRequest['questions'][number],
  value: FormValue | undefined
): string[] {
  if (!question.options?.length) {
    return [typeof value === 'string' ? value : ''];
  }
  const choice = userInputChoiceValue(value);
  return [
    ...choice.selected,
    ...(choice.customSelected ? [choice.custom] : [])
  ];
}

function userInputChoiceValue(value: FormValue | undefined): UserInputChoiceValue {
  return isUserInputChoiceValue(value)
    ? value
    : { selected: [], customSelected: false, custom: '' };
}

function isUserInputChoiceValue(value: FormValue | undefined): value is UserInputChoiceValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Array.isArray(value.selected) &&
    typeof value.customSelected === 'boolean' &&
    typeof value.custom === 'string'
  );
}

function McpForm({
  schema,
  values,
  setValues,
  disabled
}: {
  schema: { [key: string]: AgentJsonValue };
  values: Record<string, FormValue>;
  setValues: FormStateProps['setFormValues'];
  disabled: boolean;
}) {
  const properties = isObject(schema.properties) ? schema.properties : {};
  return (
    <div className="interaction-form">
      {Object.entries(properties).map(([key, value]) => {
        const field = isObject(value) ? value : {};
        const label =
          typeof field.title === 'string' ? field.title : key;
        if (field.type === 'boolean') {
          return (
            <label className="interaction-checkbox" key={key}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={Boolean(values[key])}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [key]: event.target.checked
                  }))
                }
              />
              <span>{label}</span>
            </label>
          );
        }
        const options = enumValues(field);
        const multiSelect = field.type === 'array' && Boolean(options);
        return (
          <label className="field" key={key}>
            <span>{label}</span>
            {options ? (
              <select
                multiple={multiSelect}
                disabled={disabled}
                value={
                  multiSelect
                    ? Array.isArray(values[key])
                      ? values[key]
                      : []
                    : String(values[key] ?? '')
                }
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [key]: multiSelect
                      ? Array.from(
                          event.target.selectedOptions,
                          (option) => option.value
                        )
                      : event.target.value
                  }))
                }
              >
                {!multiSelect ? <option value="">Select…</option> : null}
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={
                  field.type === 'number' || field.type === 'integer'
                    ? 'number'
                    : 'text'
                }
                disabled={disabled}
                value={String(values[key] ?? '')}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [key]: event.target.value
                  }))
                }
              />
            )}
            {typeof field.description === 'string' ? (
              <small>{field.description}</small>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}

interface InteractionSectionProps {
  interaction: InteractionRequestRecord;
  disabled: boolean;
  onRespond(decision: AgentInteractionDecision): Promise<void>;
}

interface FormStateProps {
  formValues: Record<string, FormValue>;
  setFormValues: React.Dispatch<
    React.SetStateAction<Record<string, FormValue>>
  >;
}

interface UserInputChoiceValue {
  selected: string[];
  customSelected: boolean;
  custom: string;
}

/** Declining first and the one-time accept, the primary action, last. */
function providerOptionsInOrder<T extends { action: string; providerRemembersChoice: boolean }>(options: readonly T[]): T[] {
  const rank = (option: T) => option.action !== 'ACCEPT' ? 0 : option.providerRemembersChoice ? 1 : 2;
  return [...options].sort((left, right) => rank(left) - rank(right));
}

function RejectButtons({
  interaction,
  interactionType,
  disabled,
  declineLabel = 'Deny request',
  showCancel = true,
  onRespond
}: InteractionSectionProps & {
  interactionType: 'COMMAND_APPROVAL' | 'FILE_CHANGE_APPROVAL' | 'MCP_ELICITATION';
  declineLabel?: string;
  showCancel?: boolean;
}) {
  return (
    <>
      {hasAction(interaction, 'DECLINE') ? (
        <AnswerButton
          label={declineLabel}
          variant="secondary"
          disabled={disabled}
          onClick={() => onRespond({ interactionType, action: 'DECLINE' } as AgentInteractionDecision)}
        />
      ) : null}
      {interactionType === 'COMMAND_APPROVAL' &&
      hasAction(interaction, 'DECLINE_FOR_SESSION') ? (
        <AnswerButton
          label="Deny for session"
          variant="secondary"
          disabled={disabled}
          onClick={() => onRespond({ interactionType: 'COMMAND_APPROVAL', action: 'DECLINE_FOR_SESSION' })}
        />
      ) : null}
      {showCancel && hasAction(interaction, 'CANCEL') ? (
        <AnswerButton
          label="Stop current turn…"
          variant="danger"
          disabled={disabled}
          onClick={() => onRespond({ interactionType, action: 'CANCEL' } as AgentInteractionDecision)}
        />
      ) : null}
    </>
  );
}

/**
 * Why the card's actions wait, as while the runner that takes answers is offline: said at the
 * start of each actions row and tied to its buttons. Only the actions wait; the fields stay open.
 * Read only, there are no actions: the line says whom the request waits for.
 */
const ActionsHeld = createContext<{ id: string; reason: string; readOnly?: boolean } | undefined>(undefined);

function HeldReason() {
  const held = useContext(ActionsHeld);
  return held?.reason ? <span id={held.id} className="interaction-actions__hint">{held.reason}</span> : null;
}

/** The request's one answer at a time: the control pressed holds its press until the answer is sent. */
const Answer = createContext<Action | undefined>(undefined);

const ANSWER_LOOKS = { primary: 'primary-button', secondary: 'outline-button', danger: 'danger-button interaction-actions__stop' };

function AnswerButton({
  label,
  busyLabel,
  variant = 'primary',
  disabled,
  onClick
}: {
  label: string;
  busyLabel?: string;
  variant?: keyof typeof ANSWER_LOOKS;
  disabled: boolean;
  onClick(): Promise<void>;
}) {
  const held = useContext(ActionsHeld);
  const answer = useContext(Answer)!;
  if (held?.readOnly) return null;
  return (
    <ActionButton action={answer} step={label} className={ANSWER_LOOKS[variant]} label={label} {...(busyLabel ? { busyLabel } : {})}
      disabled={disabled || Boolean(held)} aria-describedby={held?.id} onRun={onClick} />
  );
}

function formatProviderNetworkContext(
  context: AgentCommandApprovalRequest['networkApprovalContext']
): string | undefined {
  if (context?.protocol && context.host) {
    return `${context.protocol}://${context.host}`;
  }
  return context?.protocol ?? context?.host;
}

function InteractionTechnicalDetails({
  interaction,
  sourceSession
}: {
  interaction: InteractionRequestRecord;
  sourceSession?: AgentSessionRecord;
}) {
  const commandRequest =
    interaction.type === 'COMMAND_APPROVAL'
      ? (interaction.request as AgentCommandApprovalRequest)
      : undefined;
  return (
    <details className="interaction-technical">
      <summary><DisclosureChevron />Request details</summary>
      <dl className="interaction-details interaction-details--technical">
        <dt>Source</dt>
        <dd><SessionSource session={sourceSession} fallbackId={interaction.sessionId} /></dd>
        <dt>Request ID</dt>
        <dd><code>{String(interaction.providerRequestId)}</code></dd>
        {commandRequest?.command ? (
          <>
            <dt>Exact command</dt>
            <dd><code>{commandRequest.command}</code></dd>
          </>
        ) : null}
        {commandRequest?.cwd ? (
          <>
            <dt>Working directory</dt>
            <dd><code>{commandRequest.cwd}</code></dd>
          </>
        ) : null}
        {interaction.type === 'PERMISSION_APPROVAL' ? (
          <>
            <dt>Working directory</dt>
            <dd><code>{(interaction.request as AgentPermissionApprovalRequest).cwd}</code></dd>
          </>
        ) : null}
      </dl>
      {interaction.type === 'PERMISSION_APPROVAL' ? (
        <pre>{JSON.stringify((interaction.request as AgentPermissionApprovalRequest).permissions, null, 2)}</pre>
      ) : null}
    </details>
  );
}

function buildMcpContent(
  schema: { [key: string]: AgentJsonValue },
  values: Record<string, FormValue>
): AgentJsonValue {
  const properties = isObject(schema.properties) ? schema.properties : {};
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      const field = isObject(properties[key]) ? properties[key] : {};
      if (
        typeof value === 'string' &&
        (field.type === 'number' || field.type === 'integer')
      ) {
        return [key, Number(value)];
      }
      return [key, value];
    })
  );
}

function enumValues(schema: { [key: string]: AgentJsonValue }): string[] | undefined {
  if (Array.isArray(schema.enum)) {
    return schema.enum.filter((value): value is string => typeof value === 'string');
  }
  const alternatives = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;
  if (alternatives) {
    return alternatives
      .filter(isObject)
      .map((value) => value.const)
      .filter((value): value is string => typeof value === 'string');
  }
  if (isObject(schema.items)) {
    return enumValues(schema.items);
  }
  return undefined;
}

type FormValue = string | boolean | string[] | UserInputChoiceValue;

function hasAction(
  interaction: InteractionRequestRecord,
  action: InteractionRequestRecord['allowedActions'][number]
): boolean {
  return interaction.allowedActions.includes(action);
}

function interactionTitle(interaction: InteractionRequestRecord): string {
  switch (interaction.type) {
    case 'COMMAND_APPROVAL':
      return (interaction.request as AgentCommandApprovalRequest).providerOptions !==
        undefined
        ? 'Tool approval'
        : 'Command approval';
    case 'FILE_CHANGE_APPROVAL':
      return 'File change approval';
    case 'PERMISSION_APPROVAL':
      return 'Permission approval';
    case 'MCP_ELICITATION':
      return 'Respond to MCP request';
    case 'USER_INPUT':
      return 'Answer agent question';
    case 'DYNAMIC_TOOL':
      return 'Unsupported dynamic tool';
  }
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/** Which session asked: its name, then its id in mono. */
function SessionSource({ session, fallbackId }: { session: AgentSessionRecord | undefined; fallbackId: string }) {
  if (!session) {
    return <>Unknown local session <code>{fallbackId.slice(0, 8)}</code></>;
  }
  const label =
    session.providerNickname ??
    session.providerRole ??
    (session.role === 'SUBAGENT' ? 'Subagent' : 'Primary agent');
  return <>{label} <code>{session.providerSessionId ?? session.id}</code></>;
}

function isObject(
  value: AgentJsonValue | undefined
): value is { [key: string]: AgentJsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
