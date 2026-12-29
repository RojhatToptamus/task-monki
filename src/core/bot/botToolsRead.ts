import type { AgentUserInputRequest } from '../../shared/agent';
import { effectiveReviewGateStatus, openReviewFindings } from '../../shared/agentReviewFindings';
import type { BotLead, BotNote } from '../../shared/bot';
import { isTurnUnderWay } from '../../shared/chat';
import type { Repository, Task } from '../../shared/contracts';
import { inspectGitDiffEvidence } from '../../shared/diffEvidence';
import type { RemoteChangedFile } from '../../shared/remoteWork';
import { readChatConversation } from '../chat/chatConversation';
import type { BotAgents } from './BotAgents';
import type { BotLooks, LookResult } from './BotLooks';
import { holdsSecrets, type BotReader } from './BotReader';
import { agentName, agentWords, counted, isOpenTask, type BotSheet } from './BotSheet';
import { listed, quoted, ROOM_FOR_LINES, type BotToolCall } from './BotToolCall';
import type { BotToolInputs, BotToolResult } from './BotToolContract';
import { oneLine } from './botPrompts';
import { filesOf } from './leadFacts';
import { previewLines, previewState } from './previewLines';
import { around, bestOf, talkOf, wantedIn } from './oldWords';
import { Refusal } from './Refusal';

const MOST_TASKS = 60;
const MOST_PLACES = 60;
const LINES_AT_ONCE = 400;
const ENTRIES = 12;
const MOST_OF_ENTRY = 6_000;
const PASSAGES = 8;
const COMMITS = 10;
const COMMENTS = 10;
const INSTRUCTIONS = ['AGENTS.md', 'CLAUDE.md'] as const;
const MOST_OF_INSTRUCTIONS = 4_000;
/** The end of a failed log. */
const LOG_LINES = 60;

/** What the reading tools ask. */
export interface ReadingParts {
  reader: BotReader;
  sheet: BotSheet;
  agents: BotAgents;
  looks: BotLooks;
}

const cut = (text: string, limit: number) => (text.length <= limit ? text : `${text.slice(0, limit).trimEnd()}\n(It goes on.)`);
const shown = ({ text, pictures }: LookResult): BotToolResult => (pictures.length
  ? { text, images: pictures.map(({ bytes }) => ({ mimeType: 'image/png', bytes, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })) } : { text, failed: true });
const titled = ({ title }: Task) => `"${oneLine(title, 100)}"`;

/** The tools that change nothing. */
export const readingTools = ({ reader, sheet, agents, looks }: ReadingParts) => ({
  async look_at_work(call: BotToolCall, input: BotToolInputs['look_at_work']) {
    const project = input.project === undefined ? undefined : call.project(input.project);
    await call.step('READ', project ? [{ kind: 'PROJECT', id: project.id }] : call.projects.slice(0, 3).map(({ id }) => ({ kind: 'PROJECT', id })));
    const done = input.state === 'DONE';
    const tasks = await sheet.tasks(call.bot, { done, ...(project ? { repositoryId: project.id } : {}) });
    if (!tasks.length) return done ? 'No task is finished yet.' : 'No task is open.';
    const rest = (left: number) => `… ${left} more. Give project to see fewer at once.`;
    return listed(tasks.length > MOST_TASKS ? [...tasks.slice(0, MOST_TASKS), rest(tasks.length - MOST_TASKS)] : tasks, rest);
  },

  async read_task(call: BotToolCall, input: BotToolInputs['read_task']) {
    const { id } = call.task(input.task);
    await call.step('READ', [{ kind: 'TASK', id }], input.path && input.part === 'change' ? { path: oneLine(input.path, 500) } : {});
    if (!['chat', 'checks', 'preview'].includes(input.part)) await call.freshen(call.task(input.task));
    const task = call.task(input.task);
    // Whose words an app writes into its log, nobody can tell.
    await call.strangersSpeak(input.part === 'preview' ? undefined : task);
    switch (input.part) {
      case 'summary': return summary(call, task);
      case 'chat': return chat(call, task, input.before);
      case 'change': return change(call, task, input.path);
      case 'review': return review(call, task);
      case 'checks': return checks(call, task);
      case 'preview': return preview(call, task);
    }
  },

  async read_project(call: BotToolCall, input: BotToolInputs['read_project']) {
    const project = call.project(input.project);
    await call.step('READ', [{ kind: 'PROJECT', id: project.id }]);
    const place = { kind: 'BRANCH' as const, repositoryId: project.id, folder: project.path };
    const { branch, commit } = await call.host.work.defaultTip(project.id);
    const [top, commits, known, notes] = [
      await reader.top(place), await reader.commits(place, COMMITS), await call.host.work.branchChecks(project.id, commit), await call.host.stores.bots.list('notes', { state: 'ACTIVE', repository_id: project.id })
    ];
    const tasks = call.tasks.filter((task) => task.repositoryId === project.id && isOpenTask(task));
    const own = INSTRUCTIONS.find((name) => top.includes(name));
    const instructions = own ? (await reader.read(place, own).catch(() => [])).join('\n').slice(0, MOST_OF_INSTRUCTIONS) : '';
    // The bots look at the main branch in a checkout of their own. Without a preview there, its recipe says how one starts.
    const looks = call.all.tasks.find(({ botCheckout, repositoryId }) => botCheckout && repositoryId === project.id);
    const ran = looks && await call.host.work.previewReport(looks.id).catch(() => undefined);
    const recipe = top.find((name) => name === 'preview.yaml' || name === 'preview.yml');
    if (ran?.attempt) await call.strangersSpeak();
    const previewed = ran?.attempt ? previewLines(ran) : recipe ? previewLines({ snapshot: { name: '', hasConfigurationFile: true }, file: { name: recipe as 'preview.yaml', text: await call.host.work.withoutSecrets((await reader.read(place, recipe).catch(() => [])).join('\n')) } }) : [];
    const refs = await call.names.names('t', tasks.map(({ id }) => id));
    const pulls = tasks.filter(({ projection }) => ['OPEN_READY', 'OPEN_DRAFT'].includes(projection.githubPullRequest)).length;
    return quoted(`${oneLine(project.name, 80)} itself`, [
      `Last commits of ${branch}:`, ...commits, '', `At the top: ${top.join(', ')}`, ...(previewed.length ? ['', 'Its preview:', ...previewed] : []), ...(instructions ? ['', `${own} says:`, instructions] : [])
    ], {
      before: [
        `${await call.ref('project', project.id)} ${oneLine(project.name, 80)}. Main branch ${oneLine(branch, 80)}. ${known ? `Checks ${known.state.toLowerCase()}${known.failed.length ? `: ${known.failed.map((name) => oneLine(name, 80)).join(', ')}` : ''}.` : 'Its checks are not known.'} ${pulls ? `${counted(pulls, 'open pull request')} of its tasks.` : 'No pull request of its tasks is open.'} Those of other people are in read_remote_work. ${await sheet.preview(project)}${ran?.attempt ? ` For a look at ${oneLine(branch, 80)}: ${previewState(ran, (at) => call.when(at))}` : ''}`,
        tasks.length ? `Open tasks: ${tasks.slice(0, 30).map((task, index) => `${refs[index]} ${titled(task)}`).join(', ')}${tasks.length > 30 ? ` and ${tasks.length - 30} more` : ''}.` : 'No task is open.',
        ...(notes.length ? ['Notes:', ...await Promise.all(notes.map((note) => noteLine(call, note)))] : [])
      ].join('\n')
    });
  },

  async find_in_files(call: BotToolCall, input: BotToolInputs['find_in_files']) {
    const project = call.project(input.project);
    const task = input.task === undefined ? undefined : call.task(input.task);
    const place = call.place(project, task);
    if (input.words && /[\r\n]/u.test(input.words)) throw new Refusal('words is one line.');
    await call.step('SEARCHED', [{ kind: 'PROJECT', id: project.id }]);
    if (task) await call.strangersSpeak(task);
    const { found, more } = await reader.find(place, { ...(input.words ? { words: input.words } : {}), ...(input.path ? { like: input.path } : {}), most: MOST_PLACES });
    if (!found.length) return input.words ? 'These words are nowhere in the files. Try fewer of them, or leave out path.' : 'No file has a path like this.';
    return quoted(`the files of ${where(project, task)}`, more ? [...found, `There are more than ${MOST_PLACES}. Give more of the words, or a path.`] : found);
  },

  async read_file(call: BotToolCall, input: BotToolInputs['read_file']) {
    const project = call.project(input.project);
    if (holdsSecrets(input.path)) call.may('READ_SECRET', { repositoryId: project.id }, 'This file can hold secrets, so nobody reads it here. The agent of a task can say what it needs from it.');
    const task = input.task === undefined ? undefined : call.task(input.task);
    const place = call.place(project, task);
    await call.step('READ', [{ kind: 'PROJECT', id: project.id }], { path: oneLine(input.path, 500) });
    if (task) await call.strangersSpeak(task);
    const lines = await reader.read(place, input.path);
    const from = input.from ?? 1;
    if (from > Math.max(1, lines.length)) throw new Refusal(`This file has ${lines.length} lines.`);
    const shown = lines.slice(from - 1, from - 1 + (input.lines ?? LINES_AT_ONCE)).map((line, index) => `${from + index}  ${line}`);
    const goOn = (count: number) => `The file has ${lines.length} lines. Read on with from: ${from + count}.`;
    return quoted(`${oneLine(input.path, 500)} in ${where(project, task)}`, shown, {
      room: ROOM_FOR_LINES, next: goOn, before: from - 1 + shown.length < lines.length ? goOn(shown.length) : `The file has ${lines.length} lines.`
    });
  },

  async look_at_page(call: BotToolCall, input: BotToolInputs['look_at_page']): Promise<string | BotToolResult> {
    if (!/^\/(?!\/)[^\s\\]*$/u.test(input.path)) throw new Refusal('path begins with one slash and is the address after the host, like /pricing.');
    const task = input.task === undefined ? undefined : call.task(input.task);
    const project = input.project === undefined ? undefined : call.project(input.project);
    if (task && project && task.repositoryId !== project.id) throw new Refusal('This task is in another project. Leave project out to see the task.');
    const of = task ? { kind: 'TASK' as const, id: task.id } : project && { kind: 'PROJECT' as const, id: project.id };
    if (!of) throw new Refusal('Give task to see a page as a task left it, or project to see it on the main branch.');
    const id = call.id('look');
    // Whose words a page shows, and the log of its preview, nobody can tell.
    await call.strangersSpeak();
    if (task) {
      const before = await looks.taken(task.id, id);
      if (before) return shown(before);
      call.mayOrAsks('LOOK_AT_PAGE', { own: call.leadOf(task.id) !== undefined, repositoryId: task.repositoryId }, call.notOwn(task));
    }
    await call.step('LOOKED_AT_PAGE', [of], { path: oneLine(input.path, 500) });
    const { path, sizes, modes } = input;
    return shown(await looks.look(call.bot.id, { id, of, path, ...(sizes ? { sizes } : {}), ...(modes ? { modes } : {}), personAsks: call.personsWords.length > 0 }));
  },

  async read_remote_work(call: BotToolCall, input: BotToolInputs['read_remote_work']) {
    const project = call.project(input.project);
    const kind = input.kind === 'ISSUES' ? 'ISSUE' as const : 'PULL_REQUEST' as const;
    if (input.path !== undefined && !(input.number && kind === 'PULL_REQUEST')) throw new Refusal('path goes with the number of a pull request.');
    await call.step('READ', [input.number && kind === 'PULL_REQUEST' ? { kind: 'PULL_REQUEST', repositoryId: project.id, number: input.number } : { kind: 'PROJECT', id: project.id }], input.path === undefined ? {} : { path: oneLine(input.path, 500) });
    await call.strangersSpeak();
    if (input.path !== undefined) return pullRequestFile(call, project, input.number!, input.path);
    const source = `${input.kind === 'ISSUES' ? 'issues' : 'pull requests'} of ${oneLine(project.name, 80)}, which anybody can write`;
    if (input.number) {
      const item = await call.host.work.readRemoteWork({ repositoryId: project.id, kind, number: input.number });
      const change = kind === 'PULL_REQUEST' ? await call.host.work.readPullRequestChange({ repositoryId: project.id, number: input.number }) : undefined;
      return quoted(source, [
        `#${item.number} "${item.title}" by ${item.author ?? 'somebody'}, ${item.state.toLowerCase()}`, ...(item.labels.length ? [`Labels: ${item.labels.join(', ')}`] : []), item.body || '(No text.)',
        ...item.comments.slice(-COMMENTS).flatMap((comment) => ['', `${comment.author ?? 'Somebody'}${comment.createdAt ? `, ${call.when(comment.createdAt)}` : ''}:`, comment.body]),
        ...(change ? ['', 'Changed files:', ...change.files.map(changedFile)] : [])
      ], change ? { room: ROOM_FOR_LINES, before: `${change.more ? 'More than ' : ''}${counted(change.files.length, 'file')} changed. Give a path too, to read the lines of one.` } : {});
    }
    const since = input.since === undefined ? undefined : timeOf(input.since, 'since');
    const { items, unavailable } = await call.host.work.listRemoteWork({ repositoryId: project.id, kind });
    if (unavailable) throw new Refusal(unavailable.message);
    const shown = items.filter(({ updatedAt }) => !since || (updatedAt !== undefined && Date.parse(updatedAt) >= Date.parse(since)));
    if (!shown.length) return since ? 'Nothing is new since then.' : 'None is open.';
    return quoted(source, shown.map((item) => [
      `#${item.ref.number} "${item.title}"`, item.author ? `by ${item.author}` : undefined, item.updatedAt ? `changed ${call.when(item.updatedAt)}` : undefined, item.draft ? 'draft' : undefined,
      item.checks ? `checks ${item.checks.toLowerCase()}` : undefined, item.review ? item.review.toLowerCase().replace('_', ' ') : undefined
    ].filter(Boolean).join(', ')), { before: 'Give number to read one with its comments.' });
  },

  async recall(call: BotToolCall, input: BotToolInputs['recall']) {
    const before = input.before === undefined ? undefined : timeOf(input.before, 'before');
    const found = await passages(call, input.words, before);
    return found.length ? quoted('the old chat and the notes', found) : 'These words are nowhere in the old chat or the notes. Other words may find something.';
  },

  async look_at_agents(call: BotToolCall, input: BotToolInputs['look_at_agents']) {
    const lines = await agents.sheetLines(input.agent);
    const rules = await agents.ruleLines(call.bot, (id) => call.projects.find((project) => project.id === id)?.name);
    return [...(lines.length ? lines : ['Nothing is known about the agents now. Leave use out, and the app picks one.']), rules.length ? `Rules: ${rules.join(' ')}` : 'There is no rule yet.'].join('\n');
  }
});

const where = (project: Repository, task: Task | undefined) => (task ? `the task ${titled(task)}` : oneLine(project.name, 80));

/** A time that the model gave, as the app writes times. */
export function timeOf(input: string, field: string): string {
  const at = Date.parse(input);
  if (Number.isNaN(at) || !/^\d{4}-\d\d-\d\d/u.test(input)) throw new Refusal(`${field} is a time like 2026-12-29T09:00:00+01:00.`);
  return new Date(at).toISOString();
}

async function noteLine(call: BotToolCall, { id, text, source, state }: BotNote): Promise<string> {
  return `${await call.names.name('n', id)} ${oneLine(text, 240)}${source.kind === 'NOTICED' ? ' (noticed, not checked)' : ''}${state === 'FORGOTTEN' ? ' (forgotten: it no longer holds)' : ''}`;
}

async function summary(call: BotToolCall, task: Task): Promise<string> {
  const { all } = call;
  const lead = call.leadOf(task.id);
  const run = all.runs.filter((candidate) => candidate.chatId === task.id && candidate.mode !== 'SUBAGENT').sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
  const asked = all.interactionRequests.filter((request) => request.taskId === task.id && request.type === 'USER_INPUT' && request.status === 'PENDING');
  const { projection } = task;
  const gate = projection.agentReview;
  const pull = all.pullRequests.filter((candidate) => candidate.taskId === task.id && candidate.number !== undefined).sort((left, right) => right.observedAt.localeCompare(left.observedAt))[0];
  const last = run && !isTurnUnderWay(run.status) ? run.finalMessage?.trim() : undefined;
  const files = run && filesOf(run);
  const questions = await Promise.all(asked.map(async (request) => {
    const { questions: list } = request.request as AgentUserInputRequest;
    return `Its agent asks ${await call.names.name('q', request.id)}: ${list.map((question) => `${question.question}${question.options?.length ? ` (${question.options.map(({ label }) => label).join(' / ')}${question.isOther ? ', or other words' : ''})` : ''}`).join(' ')}`;
  }));
  return quoted('the task and its agent, whose words are a claim', [
    ...questions, `The brief: ${cut(lead?.brief ?? task.prompt, 3_000)}`, '', last ? `The agent's last words, ${agentName(run!.runtimeId)}:\n${cut(last, 4_000)}` : 'The agent has not said anything yet.'
  ], {
    before: [
      `${await call.ref('task', task.id)} ${titled(task)}. ${lead ? ledLine(call, lead) : 'The person leads it.'}`,
      `The app saw: ${run ? `its last turn ${isTurnUnderWay(run.status) ? `runs since ${call.when(run.startedAt)}` : `${run.status === 'COMPLETED' ? 'ended' : 'stopped before its end'}${run.endedAt ? ` ${call.when(run.endedAt)}` : ''}`}, ${files === undefined ? 'what it changed is not known' : `${counted(files, 'file')} changed in it`}.` : 'no turn yet.'} ${
        gate?.runId ? `Review: ${effectiveReviewGateStatus(gate).toLowerCase().replaceAll('_', ' ')}, ${openReviewFindings(gate.result, gate.findingDecisions ?? []).length} open.` : 'No review yet.'} ${
        pull ? `Pull request ${pull.number}: ${pull.status.toLowerCase().replaceAll('_', ' ')}, checks ${projection.ciChecks.toLowerCase().replaceAll('_', ' ')}.` : 'No pull request yet.'}`
    ].join('\n')
  });
}

/** Who works on a led task, and what holds it. */
function ledLine(call: BotToolCall, lead: BotLead): string {
  const { facts } = call.reading(lead);
  return [
    `You lead it. ${agentWords(lead.use)} works on it.`,
    facts.waits === 'OPEN' ? 'It waits for another task.' : facts.waits === 'GONE' ? 'The task that it waited for will not be finished.' : '',
    facts.halted === 'LIMIT' ? 'Its agent reached its limit.' : facts.halted === 'OUT' ? 'Its agent is signed out.' : '', facts.approvals.length ? 'It waits for the person to allow a command.' : ''
  ].filter(Boolean).join(' ');
}

/** What was said in the task itself. Its side chats are the person's, and stay out. */
async function chat(call: BotToolCall, task: Task, before: number | undefined): Promise<string> {
  const { tasks } = call.host.stores;
  const detail = await tasks.getTaskDetail(task.id);
  const said = await readChatConversation(detail, task.id, (artifactId) => tasks.readArtifact(artifactId));
  const entries = [
    ...said.messages.map((entry) => ({ ...entry, who: entry.by ?? 'Person' })), ...said.answers.map((entry) => ({ ...entry, who: `Agent, ${entry.by}` }))
  ].sort((left, right) => left.at.localeCompare(right.at));
  if (!entries.length) return 'Nothing was said in this task yet.';
  const end = before === undefined ? entries.length : Math.min(Math.max(before - 1, 0), entries.length);
  const start = Math.max(0, end - ENTRIES);
  if (end === 0) throw new Refusal('Nothing stands before this entry.');
  return quoted(`the chat of ${titled(task)}`, entries.slice(start, end).map((entry, index) => `${start + index + 1}. ${entry.who}, ${call.when(entry.at)}:\n${cut(entry.text, MOST_OF_ENTRY)}`), {
    room: ROOM_FOR_LINES, ...(start > 0 ? { before: `There are ${start} earlier entries. Read them with before: ${start + 1}.` } : {})
  });
}

const changedFile = ({ path, oldPath, additions, deletions, status, patch }: RemoteChangedFile) =>
  `${path} +${additions} -${deletions}${status === 'modified' ? '' : `, ${status}${oldPath ? ` from ${oldPath}` : ''}`}${patch === undefined && status !== 'renamed' ? ', no lines to show' : ''}`;

/** The lines of one file of a pull request, with the limits of a task's change. */
async function pullRequestFile(call: BotToolCall, project: Repository, number: number, path: string): Promise<string> {
  const { files, more } = await call.host.work.readPullRequestChange({ repositoryId: project.id, number });
  const found = files.find((entry) => entry.path === path);
  if (!found) throw new Refusal(`Pull request ${number} does not change that file${more ? ', or it is one of those that are not read' : ''}. Take the path from the list of its change.`);
  if ([found.path, found.oldPath].some((name) => name !== undefined && holdsSecrets(name))) call.may('READ_SECRET', { repositoryId: project.id }, 'This file can hold secrets, so nobody reads it here.');
  const before = `+${found.additions} -${found.deletions}, ${found.status}.`;
  if (found.patch === undefined) return `${before} The Git host shows no lines of it: it is a picture or the like, or its change is too large. Say that you did not read it.`;
  return quoted(`${oneLine(found.path, 500)} in pull request ${number} of ${oneLine(project.name, 80)}, which anybody can write`, found.patch.split('\n'), {
    room: ROOM_FOR_LINES, before, next: (count) => `The change goes on after ${count} lines, which do not fit. Say that you did not read the rest.`
  });
}

async function change(call: BotToolCall, task: Task, file: string | undefined): Promise<string> {
  const git = call.all.gitSnapshots.filter((snapshot) => snapshot.taskId === task.id).sort((left, right) => right.capturedAt.localeCompare(left.capturedAt))[0];
  const diff = git?.diffArtifactId && await call.host.stores.tasks.readArtifact(git.diffArtifactId).catch(() => undefined);
  if (!diff) return 'Nothing is changed in this task.';
  const { files, completeness } = inspectGitDiffEvidence(diff);
  const partly = completeness === 'COMPLETE' ? '' : ' The change is too large to be shown whole.';
  if (file === undefined) {
    if (!files.length) return `Nothing is changed in this task.${partly}`;
    return quoted(`the change of ${titled(task)}`, files.map((entry) => `${entry.path} +${entry.additions} -${entry.deletions}${entry.status === 'modified' ? '' : `, ${entry.status}`}`), { before: `${counted(files.length, 'file')} changed. Give a path to see one file.${partly}` });
  }
  if (holdsSecrets(file)) call.may('READ_SECRET', { repositoryId: task.repositoryId }, 'This file can hold secrets, so nobody reads it here. The agent of a task can say what it changed in it.');
  const found = files.find((entry) => entry.path === file);
  if (!found) throw new Refusal('This task does not change that file. Take the path from the list of its change.');
  return quoted(`the change of ${oneLine(found.path, 500)}`, found.blocks.flatMap(({ lines }) => lines.map(({ content }) => content)), {
    room: ROOM_FOR_LINES, before: `+${found.additions} -${found.deletions}, ${found.status}.${partly}`, next: (count) => `The change goes on after ${count} lines. Read the file itself with read_file and task.`
  });
}

function review(call: BotToolCall, task: Task): string {
  const gate = task.projection.agentReview;
  if (!gate?.runId) return 'No review yet.';
  const status = effectiveReviewGateStatus(gate);
  if (status === 'RUNNING') return 'A review runs now.';
  const open = openReviewFindings(gate.result, gate.findingDecisions ?? []);
  const by = call.all.runs.find(({ id }) => id === gate.runId)?.runtimeId;
  return quoted(`the review${by ? ` of ${agentName(by)}` : ''}, which can be wrong`, [
    gate.result?.summary ?? '', ...open.map((finding, index) => [
      `${index + 1}. ${finding.severity.toLowerCase()}, "${finding.title}"${finding.path ? `, ${finding.path}${finding.line ? `:${finding.line}` : ''}` : ''}`, finding.explanation, ...(finding.recommendation ? [`It suggests: ${finding.recommendation}`] : [])
    ].join('\n'))
  ].filter(Boolean), { before: `${status.toLowerCase().replaceAll('_', ' ')}. ${open.length} open.${status === 'STALE' ? ' The change moved on since.' : ''}` });
}

async function checks(call: BotToolCall, task: Task): Promise<string> {
  const latest = call.all.ciRollups.filter((rollup) => rollup.taskId === task.id).sort((left, right) => right.observedAt.localeCompare(left.observedAt))[0];
  if (!latest) return 'No checks yet: this task has no pull request that the app read.';
  const details = latest.checkDetails ?? [];
  const failed = details.some(({ status }) => status === 'failed');
  const logs = failed ? await call.host.work.readPullRequestCheckLogs({ taskId: task.id }).catch(() => undefined) : [];
  return quoted('the checks and their logs', [
    ...details.map(({ name, status }) => `${name}: ${status}`),
    ...(logs === undefined ? ['', 'The logs could not be read now.'] : logs.flatMap((log) => ['', `End of the log of ${log.name}:`, ...log.text.trimEnd().split('\n').slice(-LOG_LINES)]))
  ], { before: `${latest.passingCount} passed, ${latest.failingCount} failed, ${latest.pendingCount} run, for commit ${latest.headSha?.slice(0, 7) ?? 'not known'}. Read ${call.when(latest.observedAt)}.` });
}

/** Its state is what the app saw. What its log and its recipe say comes from the project. */
async function preview(call: BotToolCall, task: Task): Promise<string> {
  const report = await call.host.work.previewReport(task.id);
  if (!report) return 'This task has no files of its own yet, so it has no preview.';
  const before = `The preview of ${titled(task)}. ${previewState(report, (at) => call.when(at))}`;
  const lines = previewLines(report);
  return lines[0] ? quoted('the preview, its log and its recipe', lines, { before }) : before;
}

/** What was said, done and noted that holds these words, in whatever form a language gives them. */
async function passages(call: BotToolCall, words: string, before: string | undefined): Promise<string[]> {
  const { bots } = call.host.stores;
  const { all, bot } = call;
  const wanted = wantedIn(words);
  if (!wanted.length) throw new Refusal('Give words of three letters or more.');
  const [said, log, notes] = [await bots.list('said', { bot_id: bot.id }), await bots.logPage(bot.id), (await bots.list('notes')).filter(({ state }) => state !== 'REPLACED')];
  const did = log.filter((row) => row.kind !== 'TURN' && row.kind !== 'NOTE');
  const entries = [
    // What this turn itself reads stands before the bot already.
    ...talkOf(bot, all, said, call.turn.run.id).map(({ at, by, text }) => ({ at, who: by === 'PERSON' ? 'Person' : 'You', text })),
    ...did.map(({ at, words: what, note }) => ({ at, who: 'You did', text: [what, note].filter(Boolean).join('. ') })),
    ...await Promise.all(notes.map(async (note) => ({ at: note.createdAt, who: 'Note', text: await noteLine(call, note) })))
  ];
  return bestOf(entries.filter(({ at }) => !before || at < before), wanted, PASSAGES).map(({ at, who, text }) => `${who}, ${call.when(at)}: ${around(text, wanted)}`);
}
