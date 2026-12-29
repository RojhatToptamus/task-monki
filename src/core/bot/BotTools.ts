import { BOT_LIMITS, type BotStep } from '../../shared/bot';
import { isTurnUnderWay } from '../../shared/chat';
import { pluralize } from '../../shared/plural';
import { turnLine } from '../../shared/turnLine';
import { UserFacingError } from '../../shared/userFacingError';
import { BotPart, type BotHost } from './BotHost';
import { namesIn } from './BotPages';
import { BotReader } from './BotReader';
import { BotToolCall, type ToolTurn } from './BotToolCall';
import { inputProblem, withoutEmpty, type BotToolInputs, type BotToolName, type BotToolResult } from './BotToolContract';
import { keepingTools, type KeepingParts } from './botToolsKeep';
import { readingTools, type ReadingParts } from './botToolsRead';
import { workingTools, type WorkingParts } from './botToolsWork';
import { oneLine, reasonOf } from './botPrompts';
import { Refusal } from './Refusal';

/** The parts of the bots that a tool asks. */
export type ToolParts = Omit<ReadingParts, 'reader'> & WorkingParts & KeepingParts;

type Tools = { readonly [K in BotToolName]: (call: BotToolCall, input: BotToolInputs[K]) => Promise<string | BotToolResult> };

/** So long a call is waited for. */
const CALL_MS = 45_000;
const TOO_LONG = 'This takes too long to wait for, and it can still happen. Look what became of it before you do it again.';
const NOT_NOW = 'The app could not do this now. Look at the task or the project before you try again.';
/** A longer answer is not kept, and neither is one with pictures: only reading gives one, and reading twice does no harm. */
const MOST_OF_ANSWER = 1_000;

/**
 * Does what the model of a bot asks for with a tool. Each call is known by its turn and its own id: one that comes again
 * gets the answer that it had, and what it did is not done twice. Within a turn that is `ToolTurn.calls`. After a
 * restart it is the answer in the step of the turn, and where the app closed before that was stored, the ids of what the
 * call made (`madeFrom`).
 */
export class BotTools extends BotPart {
  private readonly tools: Tools;
  private readonly turns = new Map<string, ToolTurn>();
  private endWatch?: () => void;

  private readonly permissions: ToolParts['permissions'];

  constructor(host: BotHost, parts: ToolParts) {
    super(host);
    this.permissions = parts.permissions;
    this.tools = { ...readingTools({ ...parts, reader: new BotReader(host.work) }), ...workingTools(parts), ...keepingTools(parts) };
  }

  override async start(): Promise<void> {
    this.endWatch = this.host.onEvent((event) => {
      if (event.type === 'run.terminal' && event.runId) this.turns.delete(event.runId);
    });
  }

  override async stop(): Promise<void> {
    this.endWatch?.();
  }

  async call(name: string, { runId, callId, arguments: input }: { runId: string; callId: string; arguments: unknown }): Promise<BotToolResult> {
    const turn = await this.turnOf(runId);
    if (!turn) return { text: 'Only a turn of a bot has this tool.', failed: true };
    const known = turn.calls.get(callId);
    if (known) return known;
    const result = turn.last.then(() => this.answer(name, turn, callId, input));
    turn.last = result.catch(() => undefined);
    turn.calls.set(callId, result);
    return result;
  }

  private async turnOf(runId: string): Promise<ToolTurn | undefined> {
    const { bots, tasks } = this.host.stores;
    const run = await tasks.getRun(runId);
    if (run?.mode !== 'BOT') return undefined;
    const known = this.turns.get(runId);
    if (known) {
      known.run = run;
      return known;
    }
    const botId = (await bots.bots()).find(({ taskId }) => taskId === run.taskId)?.id;
    const { steps = [], shows = [], strangers } = (botId && await bots.turnEntry(botId, runId)) || {};
    // Two calls can come at once: the first that is here counts for both.
    const turn: ToolTurn = this.turns.get(runId) ?? { run, steps, shows, ...(strangers ? { strangers } : {}), calls: new Map(), last: Promise.resolve() };
    // One that is over gets no more calls but one that comes again, so nothing of it is kept.
    if (isTurnUnderWay(run.status)) this.turns.set(runId, turn);
    return turn;
  }

  private async answer(name: string, turn: ToolTurn, callId: string, given: unknown): Promise<BotToolResult> {
    const before = turn.steps.find((step) => step.call === callId && step.answer !== undefined);
    if (before) return { text: before.answer!, ...(before.state === 'FAILED' ? { failed: true } : {}) };
    const first = turn.steps.length;
    let timer: NodeJS.Timeout | undefined;
    const working = this.run(name, turn, callId, given).then(async (result) => {
      await this.settle(turn, turn.steps.slice(first), callId, result);
      return result;
    });
    const late = new Promise<BotToolResult>((resolve) => { timer = setTimeout(() => resolve({ text: TOO_LONG, failed: true }), CALL_MS); });
    return Promise.race([working, late]).finally(() => clearTimeout(timer));
  }

  private async run(name: string, turn: ToolTurn, callId: string, given: unknown): Promise<BotToolResult> {
    try {
      const input = withoutEmpty(given ?? {});
      const problem = inputProblem(name, input);
      if (problem) throw new Refusal(problem);
      const bot = (await this.host.stores.bots.bots()).find(({ taskId }) => taskId === turn.run.taskId);
      if (bot?.state !== 'ON') throw new Refusal('You are off. Say nothing more.');
      const call = await BotToolCall.open(this.host, this.permissions, bot, turn, callId, () => this.saveSteps(bot.id, turn));
      const result = await this.tools[name as BotToolName](call, input as never);
      return typeof result === 'string' ? { text: result } : result;
    } catch (error) {
      if (error instanceof Refusal) return { text: error.message, failed: true };
      if (error instanceof UserFacingError) return { text: reasonOf(error), failed: true };
      this.host.log(`The tool ${name} failed in run ${turn.run.id}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      return { text: NOT_NOW, failed: true };
    }
  }

  /** The steps of a call end as the call did. What the person reads of one that failed is why: its first sentence. The others tell the model what to do instead. */
  private async settle(turn: ToolTurn, steps: BotStep[], callId: string, { text, images, failed }: BotToolResult): Promise<void> {
    if (!steps.length) return;
    for (const step of steps) Object.assign(step, { state: failed ? 'FAILED' : 'DONE', ...(failed ? { note: oneLine(/^.*?[.!?](?=\s|$)/u.exec(text)?.[0] ?? text, 160) } : {}) });
    Object.assign(steps.at(-1)!, { call: callId, ...(text.length <= MOST_OF_ANSWER && !images ? { answer: text } : {}) });
    const bot = (await this.host.stores.bots.bots()).find(({ taskId }) => taskId === turn.run.taskId);
    if (bot) await this.saveSteps(bot.id, turn);
  }

  /** Keeps what the turn did so far, for its line in the chat, the cards under its words, and the list. */
  private async saveSteps(botId: string, { run, steps, shows, strangers }: ToolTurn): Promise<void> {
    const { bots, tasks } = this.host.stores;
    // The line outlives the steps: it stays with the answer once an old turn is folded.
    const words = turnLine(steps, namesIn(await tasks.snapshot())).past || (shows.length ? `Showed ${pluralize(shows.length, 'task')}` : 'Found nothing');
    await bots.log({ botId, at: run.startedAt, kind: 'TURN', runId: run.id, words, steps: steps.slice(-BOT_LIMITS.stepsOfTurn), ...(shows.length ? { shows } : {}), ...(strangers ? { strangers } : {}) });
    this.host.changed({ botId, what: 'WORK' });
  }
}
