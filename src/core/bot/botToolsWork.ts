import type { AgentUserInputRequest } from '../../shared/agent';
import { workKinds } from '../../shared/botAgents';
import { touchesInterface } from '../../shared/botGate';
import { BOT_LIMITS, type AgentUse, type BotLead, type ShownTask } from '../../shared/bot';
import { TASKS_PER_TURN } from '../../shared/botRights';
import { chatTitleFrom, isTurnUnderWay } from '../../shared/chat';
import { saysBlocked } from '../../shared/turnFailure';
import type { Repository, Task } from '../../shared/contracts';
import { INVISIBLE_CHARACTERS } from '../../shared/remoteWork';
import { diffLineCode, inspectGitDiffEvidence, type DiffLine } from '../../shared/diffEvidence';
import type { BotAgents } from './BotAgents';
import { choiceOf } from './BotAgents';
import { answerAgent, answersTo } from './agentQuestion';
import type { BotDelivery } from './BotDelivery';
import { agentName, agentWords } from './BotSheet';
import { foreign, quoted, type BotToolCall, type LedTask } from './BotToolCall';
import type { AgentWish, BotToolInputs } from './BotToolContract';
import type { BotAccess } from './BotAccess';
import type { BotStop } from './BotStop';
import type { BotWork } from './BotWork';
import { oneLine } from './botPrompts';
import { changedFiles } from './leadFacts';
import { Refusal } from './Refusal';

/** So many messages may change nothing before the bot has to do something else. */
const MESSAGES_WITHOUT_CHANGE = 3;
/** Questions to agents that the bot asks by itself in a day. */
const QUESTIONS_A_DAY = 6;
const DAY = 24 * 60 * 60_000;
const LINES_OF_CARD = 6;
const NOT_THEIR_WORDS = 'The person did not write the words in quote in this message. Copy them exactly, or leave quote out.';
/** The kind of a question to agents. */
const RESEARCH = 'Research';
const CHOSEN: Record<AgentUse['by'], string> = {
  PERSON: 'as the person chose', WORDS: 'as the person said', RULE: 'by the person\'s rule', BACKUP: 'by the backup of their rule', BOT: 'your choice', DEFAULT: 'the person\'s default'
};

export interface WorkingParts {
  agents: BotAgents;
  delivery: BotDelivery;
  work: BotWork;
  stops: BotStop;
  access: BotAccess;
}

/** Before words of the bot go to the agent of a task: whether strangers' words can be among them. */
export async function beforeWords(call: BotToolCall, { taskId, strangers }: BotLead, access: BotAccess): Promise<void> {
  if (strangers || !await call.heardStrangers()) return;
  if (!await access.strangersCome(taskId)) throw new Refusal('The turn of its agent has to start over first and has not ended yet. Try again in a moment.');
}

const wholeUse = (use: AgentUse) => `${agentWords(use)}, ${CHOSEN[use.by]}`;
const said = (call: BotToolCall) => call.personsWords.map(({ id }) => id);
const title = (task: Task) => `"${oneLine(task.title, 100)}"`;

/** The tools with which a bot runs tasks. */
export const workingTools = ({ agents, delivery, work, stops, access }: WorkingParts) => {
  /** Whether the bot may start one more, and why not. */
  const mayStart = (call: BotToolCall, repositoryId: string, count: number) => call.may('START_TASK', { repositoryId, openTasks: call.led.length + count - 1, startedInTurn: call.started + count - 1 },
    call.started + count > TASKS_PER_TURN ? `One turn starts ${TASKS_PER_TURN} tasks at most. Go on when some of them are done.`
      : `You lead ${call.led.length} open tasks, and ${call.bot.openAtMost} at most are yours at one time. Finish or stop one first.`);

  const pick = async (call: BotToolCall, input: Parameters<BotAgents['pick']>[1]) => {
    if (input.wish?.quote !== undefined && !call.saidNow(input.wish.quote)) throw new Refusal(NOT_THEIR_WORDS);
    const picked = await agents.pick(call.bot, input);
    if ('missing' in picked) throw new Refusal(`${picked.missing} Choose another agent with use, or ask the person.`);
    return picked.use;
  };

  const leadFor = async (call: BotToolCall, taskId: string, startMessageId: string, more: Pick<BotLead, 'brief' | 'kind' | 'use'> & Partial<BotLead>): Promise<BotLead> => {
    const [asked, strangers] = [said(call), await call.heardStrangers()];
    return {
      taskId, botId: call.bot.id, state: 'LEADS', noteIds: [], before: [], startMessageId, ...(asked.length ? { asked } : {}), ...(strangers ? { strangers } : {}), told: 0, repairs: 0, looks: [],
      createdAt: call.now, updatedAt: call.now, ...more
    };
  };

  return {
    async start_task(call: BotToolCall, input: BotToolInputs['start_task']) {
      const messageId = call.id('message');
      const token = call.id('task');
      const made = call.all.tasks.find(({ creationToken }) => creationToken === token);
      if (made) return started(call, made, await work.begin(messageId));
      const project = call.project(input.project);
      const kinds = workKinds(await call.host.stores.bots.list('rules', { state: 'ACTIVE' }));
      const kind = kinds.find((candidate) => candidate.toLowerCase() === input.kind.trim().toLowerCase());
      if (!kind) throw new Refusal(`kind is one of ${kinds.join(', ')}.`);
      mayStart(call, project.id, 1);
      const reads = call.bot.starts === 'READS';
      if (input.leave && reads) throw new Refusal('You only start work that changes nothing. Tell the person what you found instead.');
      const after = input.after === undefined ? undefined : waitsFor(call, input.after, project);
      const goal = input.goal === undefined ? undefined : await openGoal(call, input.goal);
      const files = await givenFiles(call, input.files ?? []);
      const use = await pick(call, { kind, repositoryId: project.id, ...(input.use ? { wish: input.use } : {}), quoted: input.use?.quote !== undefined, needs: [...(reads ? ['READ_ONLY' as const] : []), ...(call.all.attachments.some(({ id, kind: sort }) => sort === 'image' && files.includes(id)) ? ['IMAGES' as const] : [])], reads });
      const issue = input.issue === undefined ? undefined : await issueOf(call, project, input.issue);
      const name = oneLine(input.title, 80);
      const draft = files.length ? await call.host.work.copyFiles(files) : undefined;
      const task = await call.host.work.createBotTask({
        title: name, prompt: input.brief.trim(), creationToken: token, repositoryId: project.id, runtimeId: use.agent, agentSettings: await agents.settingsFor(use), ...(reads ? { reads } : {}),
        ...(draft ? { attachmentDraftId: draft } : {}), ...(issue ? { issue } : {})
      }, input.leave ? undefined : async (created) => {
        const lead = await leadFor(call, created.id, messageId, { brief: input.brief.trim(), kind, use, ...(goal ? { goalId: goal } : {}), ...(after ? { afterTaskId: after.id } : {}) });
        await call.host.stores.bots.save('leads', lead);
        await call.log({ kind: 'STARTED', taskId: created.id, repositoryId: project.id, words: name, note: after ? 'Planned' : 'Started' });
      });
      await call.step(after || input.leave ? 'PLANNED' : 'STARTED', [{ kind: 'TASK', id: task.id }], { agent: use, note: oneLine(use.why, 160) });
      // An issue has one task, which can be there already.
      if (task.creationToken !== token) throw new Refusal(`${await call.ref('task', task.id)} works on this issue already. Write to it, or read it first.`);
      return started(call, task, await work.begin(messageId));
    },

    async write_to_task(call: BotToolCall, input: BotToolInputs['write_to_task']) {
      const id = call.id('message');
      const sent = call.all.chatMessages.find((message) => message.id === id);
      if (sent) return work.whatBecameOf(sent.taskId, id);
      const own = call.own(input.task);
      await call.step('WROTE', [{ kind: 'TASK', id: own.task.id }], { agent: own.lead.use, note: oneLine(input.message, 160) });
      call.notWhilePersonWorks(own);
      call.notAfterCrashes(own);
      // Whether its last turn changed something is known once the app read it.
      if (own.reading.facts.run?.unread && work.toldSinceChange(call.all, own.lead) >= MESSAGES_WITHOUT_CHANGE) await call.freshen(own.task);
      const told = work.toldSinceChange(call.all, own.lead);
      if (told >= MESSAGES_WITHOUT_CHANGE && !input.fresh) throw new Refusal('Three messages changed nothing. Start its agent fresh, or tell the person.');
      if (own.lead.afterTaskId && own.reading.facts.waits) throw new Refusal('This task waits for another one and has no agent at work yet. It begins with its brief when the other one is done.');
      const files = await givenFiles(call, input.files ?? []);
      await beforeWords(call, own.lead, access);
      if (input.fresh) await call.host.work.updateChat({ taskId: own.task.id, fresh: true });
      await work.write(call.bot, own.lead, { id, text: input.message.trim(), asked: said(call), ...(files.length ? { files } : {}), told: told + 1 });
      // Work that was handed in and goes back is news. An addition in the middle of a turn is not.
      const { run, change } = own.reading.facts;
      if (change && run && !isTurnUnderWay(run.status)) {
        await call.log({ kind: 'SENT_BACK', taskId: own.task.id, repositoryId: own.task.repositoryId, words: own.task.title, note: `Sent back: ${firstSentence(input.message)}` });
      }
      return work.whatBecameOf(own.task.id, id);
    },

    async answer_agent(call: BotToolCall, input: BotToolInputs['answer_agent']) {
      const asked = call.all.interactionRequests.filter((request) => request.taskId === call.task(input.task).id && request.type === 'USER_INPUT');
      const id = call.find(input.question, 'q', asked.map((request) => ({ kind: 'q', id: request.id, name: (request.request as AgentUserInputRequest).questions[0]?.question ?? '' })), 'open question of this agent');
      const request = asked.find((candidate) => candidate.id === id)!;
      const answer = input.answer.trim();
      if (request.status !== 'PENDING') {
        const { questions: over } = request.request as AgentUserInputRequest;
        const given = request.decision?.interactionType === 'USER_INPUT' ? request.decision.answers : undefined;
        if (given && over.every((question, index) => given[question.id]?.[0] === answersTo(over, answer)[index])) return 'Answered. The agent goes on.';
        throw new Refusal('This question is not open any more. Read the task to see what became of it.');
      }
      const own = call.own(input.task);
      await call.step('ANSWERED', [{ kind: 'TASK', id: own.task.id }], { agent: own.lead.use, note: oneLine(answer, 160) });
      const { questions } = request.request as AgentUserInputRequest;
      if (questions.some(({ isSecret }) => isSecret)) throw new Refusal('The agent asks for a secret, and only the person has it. Ask them to answer it in the task.');
      // As Claude asks it: whether to go on with a model that answers what this one refused, also from now on.
      if (questions.some(({ question }) => saysBlocked(question))) throw new Refusal('The provider of this agent blocked what it was asked, and the agent offers another model. Only the person decides that, in the task. Tell them.');
      const answers = answersTo(questions, answer);
      await beforeWords(call, own.lead, access);
      // It chose for now, and still wants to hear the person: its card outlives the question of the agent.
      for (const card of await call.host.stores.bots.list('questions', { bot_id: call.bot.id, task_id: own.task.id, state: 'OPEN' })) {
        if (card.about?.agentAsks !== request.id || (call.personsWords.length && card.createdAt < call.turn.run.startedAt)) continue;
        const { about: _about, ...rest } = card;
        await call.host.stores.bots.save('questions', rest);
      }
      await answerAgent(call.host, request, answers);
      return 'Answered. The agent goes on.';
    },

    async stop_task(call: BotToolCall, input: BotToolInputs['stop_task']) {
      const reason = oneLine(input.reason, 200);
      if (input.task.trim().toUpperCase() === 'ALL') {
        call.may('STOP_ALL', {}, 'Only the person stops everything.');
        await call.step('STOPPED', call.led.map(({ taskId }) => ({ kind: 'TASK', id: taskId })));
        // The permission stays, and so does this turn. Only the person's press ends them.
        const { working } = await stops.all(call.bot.id, reason, { runId: call.turn.run.id, own: false });
        const names = await Promise.all(working.map((id) => call.ref('task', id)));
        return names.length ? `Stopped, but the agent in ${names.join(', ')} has not ended yet. Tell the person.` : 'Stopped all that works. Nothing is deleted.';
      }
      const stopped = (await call.host.stores.bots.logPage(call.bot.id)).some((row) => row.kind === 'STOPPED' && row.runId === call.turn.run.id && row.taskId === call.task(input.task).id);
      if (stopped && !call.works(call.task(input.task).id)) return 'Stopped. Its files stay.';
      const own = call.own(input.task, 'STOP_TASK');
      await call.step('STOPPED', [{ kind: 'TASK', id: own.task.id }], { note: reason });
      // Where the person says stop, their word counts, and not that they wrote in the task a minute ago.
      if (!call.personsWords.length) call.notWhilePersonWorks(own);
      const ended = await stops.task(own.lead, reason, call.turn.run.id);
      return ended ? 'Stopped. Its files stay.' : 'The agent was told to stop and has not ended yet. Tell the person, who can end it in the task.';
    },

    async review_task(call: BotToolCall, input: BotToolInputs['review_task']) {
      const { id } = call.task(input.task);
      if (call.leadOf(id) && call.works(id, 'REVIEW')) return 'A review of it runs now. You hear its end.';
      const own = call.own(input.task);
      const by = input.by && await pick(call, { kind: 'Reviews', repositoryId: own.task.repositoryId, wish: input.by, quoted: input.by.quote !== undefined, needs: ['REVIEW'], reads: true });
      await call.step('ASKED_REVIEW', [{ kind: 'TASK', id: own.task.id }], { ...(by ? { agent: by } : {}), ...(input.look_for ? { note: oneLine(input.look_for, 160) } : {}) });
      call.notWhilePersonWorks(own);
      call.notAfterCrashes(own);
      await call.host.work.startReview({ taskId: own.task.id, ...(input.look_for ? { target: { type: 'CUSTOM', instructions: input.look_for.trim() } } : {}), ...(by ? { settings: await agents.settingsFor(by) } : {}) }, { botId: call.bot.id });
      return 'The review started. You hear its end.';
    },

    async deliver_task(call: BotToolCall, input: BotToolInputs['deliver_task']) {
      const task = call.task(input.task);
      const lead = call.leadOf(task.id);
      call.mayOrAsks(input.through, { own: lead !== undefined, repositoryId: task.repositoryId }, call.notOwn(task));
      await call.freshen(task);
      const own: LedTask = { task: call.task(input.task), lead: lead!, reading: call.reading(lead!) };
      await call.step('MADE_READY', [{ kind: 'TASK', id: task.id }]);
      call.notWhilePersonWorks(own);
      call.notAfterCrashes(own);
      const { facts, gate, diffArtifactId } = own.reading;
      if (gate.busy) throw new Refusal('Its agent still works, or something waits in this task. Hand it in when that is over.');
      if (!facts.change) throw new Refusal('This task has no change to hand in.');
      const files = diffArtifactId ? changedFiles(await call.host.stores.tasks.readArtifact(diffArtifactId)) : [];
      if (touchesInterface(files) && !facts.look?.full && input.unseen === undefined) throw new Refusal('This change touches the interface and you have not seen its pages. Look with look_at_page, or name what nobody saw in unseen.');
      const deliver = { through: input.through, change: facts.change, ...(input.unseen ? { unseen: oneLine(input.unseen, 160) } : {}), at: call.now };
      await call.host.stores.bots.save('leads', { ...lead!, deliver, updatedAt: call.now });
      return delivery.next({ ...lead!, deliver });
    },

    async set_agent(call: BotToolCall, input: BotToolInputs['set_agent']) {
      const task = call.task(input.task);
      const lead = call.leadOf(task.id);
      const quoted = input.use.quote !== undefined;
      if (quoted && !call.saidNow(input.use.quote!)) throw new Refusal(NOT_THEIR_WORDS);
      const id = call.id('handover');
      const repeats = lead !== undefined && (lead.giving?.messageId === id || call.all.chatMessages.some((message) => message.id === id));
      // Their words for this task give way to newer ones of theirs, and their choice in its menu to nothing that a bot does.
      if (!repeats) {
        call.may('CHOOSE_AGENT', { own: lead !== undefined, repositoryId: task.repositoryId, personChose: lead?.use.by === 'PERSON' || (lead?.use.by === 'WORDS' && !quoted) },
          lead ? `The person chose ${agentName(lead.use.agent)} for this. Ask them.` : call.notOwn(task));
      }
      await call.step('GAVE', [{ kind: 'TASK', id: task.id }], { agent: { ...lead!.use, ...choiceOf(input.use), by: quoted ? 'WORDS' : 'BOT', why: oneLine(input.use.why, 400) }, note: oneLine(input.use.why, 160) });
      // The word of the person counts also where they wrote in the task a minute ago.
      if (!quoted && !repeats) call.notWhilePersonWorks({ task, lead: lead!, reading: call.reading(lead!) });
      if (!repeats) call.notAfterCrashes({ task, lead: lead!, reading: call.reading(lead!) });
      await beforeWords(call, lead!, access);
      const given = await agents.change(call.bot, lead!, { id, wish: input.use, quoted, handover: input.handover.trim(), now: input.now === true, asked: said(call) });
      if ('refused' in given) throw new Refusal(given.refused);
      call.settle({ agent: given.use });
      return `${wholeUse(given.use)}. It ${input.now ? 'begins now' : 'begins as soon as no turn runs in this task'}.`;
    },

    async ask_agents(call: BotToolCall, input: BotToolInputs['ask_agents']) {
      const ids = input.of.map((_wish, index) => ({ token: call.id(`task ${index}`), message: call.id(`message ${index}`) }));
      const madeBy = (token: string) => call.all.tasks.find(({ creationToken }) => creationToken === token);
      const about = input.task === undefined ? undefined : call.task(input.task);
      const question = input.question.trim();
      let uses: AgentUse[] = [];
      let more: { repositoryId?: string; goalId?: string } = {};
      if (!ids.every(({ token }) => madeBy(token))) {
        const repositoryId = input.project === undefined ? about?.repositoryId : call.project(input.project).id;
        // A question without a project reads nothing of one, so any of the bot's stands for it.
        mayStart(call, repositoryId ?? call.projects[0]?.id ?? '', ids.length);
        if (!call.personsWords.length && askedByItself(call) >= QUESTIONS_A_DAY) throw new Refusal(`You asked agents ${QUESTIONS_A_DAY} times today by yourself. Decide with what you know, or ask the person.`);
        more = { ...(repositoryId ? { repositoryId } : {}), ...(input.goal === undefined ? {} : { goalId: await openGoal(call, input.goal) }) };
        uses = await Promise.all(input.of.map((wish: AgentWish) => pick(call, { kind: RESEARCH, ...(repositoryId ? { repositoryId } : {}), wish, quoted: wish.quote !== undefined, needs: ['READ_ONLY'], reads: true })));
      }
      const names: string[] = [];
      for (const [index, { token, message }] of ids.entries()) {
        const use = uses[index];
        if (use) await call.step('ASKED_AGENTS', about ? [{ kind: 'TASK', id: about.id }] : [], { agent: use, note: oneLine(question, 160) });
        const task = madeBy(token) ?? await call.host.work.createBotTask({
          title: chatTitleFrom(question, 80), prompt: question, creationToken: token, reads: true, ...(more.repositoryId ? { repositoryId: more.repositoryId } : {}), runtimeId: use!.agent, agentSettings: await agents.settingsFor(use!)
        }, async (created) => call.host.stores.bots.save('leads', await leadFor(call, created.id, message, { brief: question, kind: RESEARCH, use: use!, ...(more.goalId ? { goalId: more.goalId } : {}) })));
        await work.begin(message, about && { chatId: about.id, title: about.title });
        names.push(`${await call.ref('task', task.id)} ${agentWords({ agent: task.runtimeId, ...(task.agentSettings.model ? { model: task.agentSettings.model } : {}) })}`);
      }
      return `Asked: ${names.join(', ')}. None of them hears of the others. The answers arrive together in a later turn.`;
    },

    async show_task(call: BotToolCall, input: BotToolInputs['show_task']) {
      call.own(input.task, 'READ_PROJECT');
      await call.freshen(call.task(input.task));
      const own = call.own(input.task, 'READ_PROJECT');
      const { facts, diffArtifactId } = own.reading;
      if (!facts.change) throw new Refusal('This task has no change to show.');
      if (facts.run && isTurnUnderWay(facts.run.status)) throw new Refusal('Its agent still works. Show it when the turn is over.');
      const diff = diffArtifactId ? inspectGitDiffEvidence(await call.host.stores.tasks.readArtifact(diffArtifactId)).files : [];
      const lines = input.lines && linesOf(diff.find(({ path }) => path === input.lines!.path)?.blocks.flatMap((block) => block.lines) ?? [], input.lines);
      const claims: NonNullable<ShownTask['claims']> = [];
      for (const { from, words } of input.claims ?? []) {
        const agent = choiceOf({ agent: from }).agent;
        const spoke = call.all.runs.some((run) => run.taskId === own.task.id && run.runtimeId === agent && flat(run.finalMessage ?? '').includes(flat(words)));
        if (!spoke) throw new Refusal(`${agentName(agent)} did not write these words in this task. Copy them exactly, or leave claims out.`);
        claims.push({ from: agent, words: foreign(words).trim() });
      }
      await call.show({ taskId: own.task.id, ...(claims.length ? { claims } : {}), ...(lines ? { lines: { path: input.lines!.path, change: facts.change, text: lines.join('\n') } } : {}) });
      const seen = touchesInterface(changedFilesOf(diff)) ? facts.look?.full ? 'Pages: seen.' : 'Pages: not seen.' : 'It changes no page.';
      return `What the app saw of ${title(own.task)}: ${facts.review ? `review, ${facts.review.open} open.` : 'no review yet.'} ${facts.pull ? `Pull request ${facts.pull.number}, checks ${facts.pull.checks.toLowerCase()}.` : 'No pull request yet.'} ${seen}${
        lines ? `\n${quoted(`the change of ${oneLine(input.lines!.path, 500)}`, lines)}` : ''}`;
    }
  };
};

const flat = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
const firstSentence = (text: string) => oneLine(/^[\s\S]*?[.!?](?=\s|$)/u.exec(text.trim())?.[0] ?? text, 200);
const changedFilesOf = (files: ReturnType<typeof inspectGitDiffEvidence>['files']) => files.map(({ path, status }) => ({ path, added: [], ...(status === 'deleted' ? { deleted: true as const } : {}) }));

/** At most six lines, as they stand in the change. */
function linesOf(change: readonly DiffLine[], { from, to }: { from: number; to: number }): string[] {
  if (to < from || to - from >= LINES_OF_CARD) throw new Refusal(`lines holds ${LINES_OF_CARD} lines at most, from the first to the last.`);
  const added = change.filter(({ kind, newLine }) => kind === 'addition' && newLine !== undefined && newLine >= from && newLine <= to);
  if (added.length !== to - from + 1) throw new Refusal('These lines are not all new in this change. Take their numbers from read_file with task.');
  const lines = added.map(diffLineCode);
  // The person decides by what they see here.
  if (lines.some((line) => line.search(INVISIBLE_CHARACTERS) >= 0)) throw new Refusal('These lines hold characters that nobody can see. Tell the person, and leave lines out.');
  const text = lines.join('\n');
  if (!text.trim() || text.length > BOT_LIMITS.linesOfCard) throw new Refusal('These lines are empty or too long for the card. Choose others, or leave lines out.');
  return lines;
}

async function started(call: BotToolCall, task: Task, begun: Awaited<ReturnType<BotWork['begin']>>): Promise<string> {
  const lead = await call.host.stores.bots.get('leads', task.id);
  const name = await call.ref('task', task.id);
  if (!lead) return `Task ${name} is made and left to the person. Nothing works on it.`;
  if (lead.afterTaskId) return `Task ${name} waits until ${await call.ref('task', lead.afterTaskId)} is done, then it starts. ${wholeUse(lead.use)}.`;
  return begun === 'SENT' ? `Task ${name} started. ${wholeUse(lead.use)}.` : `Task ${name} is made, but its agent did not start: ${begun.why} Tell the person.`;
}

/** The task that a new one waits for. One that will never be finished is no reason to wait, and one that is done is none either. */
function waitsFor(call: BotToolCall, input: string, project: Repository): Task | undefined {
  const task = call.task(input);
  if (task.repositoryId !== project.id) throw new Refusal('after is a task of the same project. Work in another one does not wait.');
  if (task.workflowPhase === 'DONE' || task.projection.githubPullRequest === 'MERGED') return undefined;
  if (task.workflowPhase === 'ARCHIVED' || task.workflowPhase === 'CANCELED') throw new Refusal('The task in after will not be finished. Leave after out, or wait for another one.');
  return task;
}

/** A goal has one open task at most, so that each piece of work shows what it brought. */
async function openGoal(call: BotToolCall, input: string): Promise<string> {
  const goals = await call.host.stores.bots.list('goals', { bot_id: call.bot.id, state: 'ACTIVE' });
  const id = call.find(input, 'g', goals.map((goal) => ({ kind: 'g', id: goal.id, name: goal.title })), 'goal');
  const [open] = call.led.filter(({ goalId }) => goalId === id);
  if (open) throw new Refusal(`${await call.ref('task', open.taskId)} works on this goal already. It takes one task at a time.`);
  return id;
}

/** Files that the person sent to the bot itself. */
async function givenFiles(call: BotToolCall, inputs: readonly string[]): Promise<string[]> {
  const files = call.all.attachments.filter(({ taskId }) => taskId === call.bot.taskId).map(({ id, displayName }) => ({ kind: 'f' as const, id, name: displayName }));
  return inputs.map((input) => call.find(input, 'f', files, 'file from the person'));
}

async function issueOf(call: BotToolCall, project: Repository, number: number) {
  const { items, unavailable } = await call.host.work.listRemoteWork({ repositoryId: project.id, kind: 'ISSUE', query: String(number) });
  if (unavailable) throw new Refusal(unavailable.message);
  const issue = items.find(({ ref }) => ref.number === number);
  if (!issue) throw new Refusal(`There is no open issue ${number} in this project.`);
  return issue.ref;
}

/** How many questions the bot asked agents in the last day without a word of the person. */
function askedByItself(call: BotToolCall): number {
  const talks = new Set(call.all.tasks.filter(({ kind }) => kind === 'TALK').map(({ id }) => id));
  const since = Date.parse(call.now) - DAY;
  return new Set(call.allLeads.filter(({ taskId, asked, createdAt }) => talks.has(taskId) && !asked && Date.parse(createdAt) >= since).map(({ createdAt, brief }) => `${createdAt} ${brief}`)).size;
}
