import path from 'node:path';
import { REDACTED_CREDENTIAL, type AgentCommandApprovalRequest, type AgentExecutionSettings, type AgentFileChangeApprovalRequest, type AgentInteractionDecision, type InteractionRequestRecord } from '../../shared/agent';
import type { BotLead } from '../../shared/bot';
import type { Task, TaskSnapshot } from '../../shared/contracts';
import { neverApproved } from './neverApproved';

/** What the agent's tool does to files. The app checked that they lie in the worktree before it offered a yes (`AgentInteractionPolicy`). */
const ON_FILES = ['edit', 'delete', 'move', 'read'];

export function isApproval({ type }: Pick<InteractionRequestRecord, 'type'>): boolean {
  return type === 'COMMAND_APPROVAL' || type === 'FILE_CHANGE_APPROVAL' || type === 'PERMISSION_APPROVAL';
}

/** The words of a command, where a request is about one. */
export function commandOf({ type, request }: Pick<InteractionRequestRecord, 'type' | 'request'>): string | undefined {
  return type === 'COMMAND_APPROVAL' && !onFiles(request as AgentCommandApprovalRequest) ? (request as AgentCommandApprovalRequest).command?.trim() || undefined : undefined;
}

function onFiles({ commandActions, paths }: AgentCommandApprovalRequest): boolean {
  const kind = (commandActions?.[0] as { kind?: unknown } | undefined)?.kind;
  return Boolean(paths?.length) && typeof kind === 'string' && ON_FILES.includes(kind);
}

export const withoutSandbox = ({ sandbox }: Pick<AgentExecutionSettings, 'sandbox'>): boolean => sandbox === 'DANGER_FULL_ACCESS';

/**
 * Whether the agent's own reviewer may answer in the person's place. A reviewer takes a command that the brief names for
 * the person's wish, also where the brief says that it is none. So a task gets none that began from an issue or in a turn
 * of the bot without words of the person, or that got a message from a turn that had read words of strangers. Where a sandbox holds the agent, nobody lets it out: it works inside, and
 * the app answers what it asks for beyond that.
 */
export function mayBeReviewed({ taskId, startMessageId, asked, strangers }: Pick<BotLead, 'taskId' | 'startMessageId' | 'asked' | 'strangers'>, { remoteSource }: Pick<Task, 'remoteSource'>, settings: Pick<AgentExecutionSettings, 'sandbox'>): boolean {
  // A task that the person handed over began with their own message.
  const personBegan = startMessageId === taskId || Boolean(asked?.length);
  return withoutSandbox(settings) && personBegan && !remoteSource && !strangers;
}

/** One command in one folder of a worktree. Nothing where a part of it is hidden, reaches a host or runs elsewhere: then nobody can say that it is the same. */
function sameCommandKey(request: AgentCommandApprovalRequest, worktreePath: string): string | undefined {
  const { command, cwd, networkApprovalContext } = request;
  if (!command?.trim() || command.includes(REDACTED_CREDENTIAL) || networkApprovalContext) return undefined;
  // Where links lead, the app looked before it offered a yes. Here one name of the folder has to be the other.
  const inside = path.relative(worktreePath, path.resolve(worktreePath, cwd ?? '.'));
  return inside.startsWith('..') || path.isAbsolute(inside) ? undefined : JSON.stringify([command, inside]);
}

/** Whether the person said yes to exactly this command before, in the same folder of a worktree of this project. The app's own yes is none. */
export function approvedBefore(record: InteractionRequestRecord, all: Pick<TaskSnapshot, 'interactionRequests' | 'tasks' | 'agentSessions'>): boolean {
  const folderOf = ({ sessionId }: InteractionRequestRecord) => all.agentSessions.find(({ id }) => id === sessionId)?.worktreePath;
  const projectOf = ({ taskId }: InteractionRequestRecord) => all.tasks.find(({ id }) => id === taskId)?.repositoryId;
  const [folder, project] = [folderOf(record), projectOf(record)];
  const wanted = folder && sameCommandKey(record.request as AgentCommandApprovalRequest, folder);
  if (!wanted || !project) return false;
  return all.interactionRequests.some((known) => {
    if (known.id === record.id || known.type !== 'COMMAND_APPROVAL' || known.status !== 'RESOLVED' || known.answeredBy || projectOf(known) !== project) return false;
    const place = folderOf(known);
    return Boolean(known.decision?.action.startsWith('ACCEPT')) && commandOf(known) !== undefined && place !== undefined && sameCommandKey(known.request as AgentCommandApprovalRequest, place) === wanted;
  });
}

/**
 * What the app answers in the person's place where no second agent does: yes to a change of files in the worktree and
 * to a command that the person approved before, and no to all else, as to each release, tag, push and deletion at the Git
 * host. `allowed`: a command that they let through once, by a press on these very words.
 */
export function mayPass(record: InteractionRequestRecord, all: Parameters<typeof approvedBefore>[1], allowed?: string): boolean {
  if (!record.allowedActions.includes('ACCEPT') || record.policyWarnings.length) return false;
  if (record.type === 'FILE_CHANGE_APPROVAL') return (record.request as AgentFileChangeApprovalRequest).grantRoot === undefined;
  if (record.type !== 'COMMAND_APPROVAL') return false;
  const command = commandOf(record);
  return command === undefined ? onFiles(record.request as AgentCommandApprovalRequest) : command === allowed || (!neverApproved(command) && approvedBefore(record, all));
}

/** A yes to this one request, or a no, in the terms of its agent. Nothing where the agent offers no such answer. */
export function answerTo({ type, request, allowedActions }: InteractionRequestRecord, yes: boolean): AgentInteractionDecision | undefined {
  const { providerOptions } = request as AgentCommandApprovalRequest;
  const action = yes ? 'ACCEPT' as const : 'DECLINE' as const;
  if (type === 'COMMAND_APPROVAL' && providerOptions) {
    const option = providerOptions.find((candidate) => candidate.action === action && !candidate.providerRemembersChoice);
    if (option && allowedActions.includes(action)) return { interactionType: type, action, providerOptionId: option.id };
  } else if (allowedActions.includes(action)) return { interactionType: type, action } as AgentInteractionDecision;
  return !yes && allowedActions.includes('CANCEL') ? { interactionType: type, action: 'CANCEL' } as AgentInteractionDecision : undefined;
}
