import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { botRules, goesOnBlock, sheetText, wakeText } from '../core/bot/botPrompts';
import { createHost, type Host } from '../host/composeHost';
import { nodeHostExecutables } from '../host/nodeExecutables';
import type { AgentExecutionSettings } from '../shared/agent';
import { botAnswer, isTurnUnderWay, rewriteOf } from '../shared/chat';
import { judge, shownOf, type Outcome, type Scenario } from './botWords/judge';
import { callToy, type ToyCall, type ToyState } from './botWords/tools';
import { fill, patch, sheetOf, toyWorld, ZONE } from './botWords/world';

/*
 * Measures the words of `botPrompts.ts` and of the tools with real turns in a made-up world, through the app's own
 * agents. It uses the person's account, so it runs by hand alone: before and after a sentence changes.
 *
 *   npm run check:bot-words -- --voice sonnet|haiku|luna [--only id,id]
 *   npm run check:bot-words -- --voice sonnet --life [--then luna]
 */
const VOICES = {
  sonnet: { settings: { runtimeId: 'claude-agent-acp', model: 'sonnet', reasoningEffort: 'low' }, passes: 33 },
  haiku: { settings: { runtimeId: 'claude-agent-acp', model: 'haiku' }, passes: 31 },
  luna: { settings: { runtimeId: 'codex', model: 'gpt-6-luna', reasoningEffort: 'low' }, passes: 28 }
} satisfies Record<string, { settings: AgentExecutionSettings; passes: number }>;
type Voice = keyof typeof VOICES;

const TURN_MS = 4 * 60_000;
/** Above this much of its five-hour window Codex gets no turn, so that none ever runs on paid credits. */
const MOST_OF_WINDOW = 60;
/** In the long life another agent speaks from this turn on, and as much time lies between two of them. */
const SWITCH_AT = 16;
const BETWEEN_TURNS_MS = 55 * 60_000;

interface Result extends Outcome { id: string; voice: Voice; fresh: boolean; seconds: number; tokens: number[] }

async function main(): Promise<void> {
  const options = readOptions(process.argv.slice(2));
  const { scenarios, life } = JSON.parse(await fs.readFile(path.join(process.cwd(), 'src', 'dev', 'botScenarios.json'), 'utf8')) as Record<'scenarios' | 'life', Scenario[]>;
  const list = (options.life ? life : scenarios).filter(({ id }) => !options.only || options.only.includes(id));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-bot-words-'));
  const report = path.join(process.cwd(), '.local', 'bot-words', `${options.life ? 'life' : options.voice}-${new Date().toISOString().replace(/[:.]/gu, '-')}.jsonl`);
  await fs.mkdir(path.dirname(report), { recursive: true });
  const talk = await openTalk(root);
  const results: Array<{ result: Result; scenario: Scenario }> = [];
  try {
    let state = newState();
    for (const [index, scenario] of list.entries()) {
      const voice = options.life && options.then && index + 1 >= SWITCH_AT ? options.then : options.voice;
      if (!options.life) state = newState();
      else if (index > 0) state.world.now = new Date(Date.parse(state.world.now) + BETWEEN_TURNS_MS).toISOString();
      const fresh = !options.life || index === 0 || Boolean(scenario.fresh) || voice !== results.at(-1)?.result.voice;
      const result = await talk.turn(state, scenario, voice, fresh);
      results.push({ result, scenario });
      await fs.appendFile(report, `${JSON.stringify(result)}\n`);
      print(result, scenario);
      if (options.life) remember(state, scenario, result);
    }
  } finally {
    await talk.close();
    await fs.rm(root, { recursive: true, force: true });
  }
  summarize(results, options);
  console.log(`Every answer and call: ${report}`);
}

function readOptions(argv: string[]): { voice: Voice; then?: Voice; life: boolean; only?: string[] } {
  const value = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const voiceOf = (name: string) => {
    const voice = value(name);
    if (voice !== undefined && !(voice in VOICES)) throw new Error(`${name} is one of ${Object.keys(VOICES).join(', ')}.`);
    return voice as Voice | undefined;
  };
  const [voice, then, only] = [voiceOf('--voice'), voiceOf('--then'), value('--only')?.split(',')];
  if (!voice) throw new Error('Name a voice: --voice sonnet, haiku or luna. The turns run on your own account.');
  return { voice, life: argv.includes('--life'), ...(then ? { then } : {}), ...(only ? { only } : {}) };
}

function newState(): ToyState {
  const world = toyWorld();
  const said = [...world.words.filter(({ who }) => who === 'PERSON').map(({ text }) => text), ...world.old.filter(({ who }) => who === 'Person').map(({ text }) => text)];
  return { world, said, woken: false, calls: [], made: 0, seen: new Set(), wrote: {} };
}

/** What both sides said in the long life stands in the next sheet, and `recall` finds it. */
function remember({ world, said }: ToyState, scenario: Scenario, result: Result): void {
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(world.now));
  const shown = shownOf(result, scenario);
  if (scenario.said) {
    said.push(scenario.said);
    world.words.push({ who: 'PERSON', at: world.now, text: scenario.said });
    world.old.push({ who: 'Person', at, text: scenario.said });
  }
  if (!shown) return;
  world.words.push({ who: 'BOT', at: world.now, text: shown });
  world.old.push({ who: 'You', at, text: shown });
}

/** The main bot in a host of its own, whose knowledge and tools are those of the made-up world. */
async function openTalk(root: string) {
  const host = await createHost({
    profileRoot: path.join(root, 'profile'), appVersion: 'bot-words', defaultRepositoryPath: root, bots: true, executables: nodeHostExecutables(process.cwd()),
    service: () => ({
      worktreeRoot: path.join(root, 'worktrees'), noProjectRoot: path.join(root, 'no-project'),
      acpExecutablePaths: { 'claude-agent-acp': path.join(process.cwd(), 'node_modules', '.bin', 'claude-agent-acp') }, log: (line) => console.error(line)
    })
  });
  await host.init();
  const bots = host.service.bots!;
  const bot = (await host.persistence.bots.bots())[0]!;
  const appWords = bots.turns.words.bind(bots.turns);
  return {
    async turn(state: ToyState, scenario: Scenario, voice: Voice, fresh: boolean): Promise<Result> {
      if (voice === 'luna') await assertCodexMayRun();
      const { world } = state;
      patch(world, scenario.patch);
      state.woken = !scenario.said;
      state.calls = [];
      const said = scenario.said && fill(scenario.said);
      if (said) state.said.push(said);
      const own = said ?? wakeText({ language: world.language, notices: scenario.wake!.map(fill), again: false });
      const newSession = async () => `${sheetText(sheetOf(world))}\n\n${own}`;
      // The app asks again by itself for an answer in the letters of another language.
      await host.persistence.bots.change(bot.id, (current) => ({ ...current, language: world.language === 'Turkish' ? 'tr' : 'en' }));
      bots.turns.words = async (input) => (input.message.wake?.rewrites ? appWords(input) : {
        rules: botRules({ name: 'Monki' }, []), goesOn: !fresh, newSession,
        prompt: fresh ? await newSession() : said ? `${own}\n\n${goesOnBlock({ now: world.now, zone: ZONE, language: world.language, changes: [] })}` : own
      });
      bots.callTool = (name, input) => callToy(state, name, input.arguments);
      await host.service.updateChat({ taskId: bot.taskId, settings: VOICES[voice].settings });
      const began = Date.now();
      const { id } = said ? await host.service.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text: said }) : await bots.turns.wake(bot, scenario.wake!, []);
      const { run, tokens, detail } = await ended(host, bot.taskId, id);
      const answer = run && said ? await answered(host, bot.taskId, run.id) : run?.finalMessage ?? '';
      if (!answer && detail) console.error(`${scenario.id}: ${detail}`);
      return { id: scenario.id, voice, fresh, completed: run?.status === 'COMPLETED', answer, calls: state.calls as ToyCall[], seconds: Math.round((Date.now() - began) / 1_000), tokens };
    },
    close: () => host.shutdown()
  };
}

/** The end of the turn that a message opened, and what each of its calls to the model read. */
async function ended(host: Host, taskId: string, messageId: string) {
  for (const until = Date.now() + TURN_MS; Date.now() < until;) {
    const { chatMessages, runs, agentUsageSnapshots } = await host.service.getTaskDetail(taskId);
    const message = chatMessages.find(({ id }) => id === messageId);
    const run = runs.find(({ id }) => id === message?.runId);
    if (!message || message.state === 'NOT_SENT' || (run && !isTurnUnderWay(run.status))) {
      const tokens = agentUsageSnapshots.filter(({ runId }) => runId === run?.id).sort((left, right) => left.observedAt.localeCompare(right.observedAt)).map(({ last, total }) => last.totalTokens || total.totalTokens);
      return { run, tokens, detail: message?.detail ?? run?.terminalReason };
    }
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
  await host.service.stopChat({ taskId });
  return { run: undefined, tokens: [], detail: 'The turn took too long.' };
}

/** What stands in the chat in the end, also where the first answer had to be written again. */
async function answered(host: Host, taskId: string, runId: string): Promise<string> {
  // The app looks at an answer as its turn ends.
  await new Promise((resolve) => { setTimeout(resolve, 500); });
  const again = rewriteOf(runId, (await host.service.getTaskDetail(taskId)).chatMessages);
  if (again) {
    console.log(`      The answer of ${runId} was asked for again.`);
    await ended(host, taskId, again.id);
  }
  const { runs, chatMessages } = await host.service.getTaskDetail(taskId);
  return botAnswer(runs.find(({ id }) => id === runId)!, runs, chatMessages);
}

/** Reads the person's window from Codex itself. It throws where that is not known, or too much is used. */
async function assertCodexMayRun(): Promise<void> {
  const child = spawn('codex', ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const answers = createInterface({ input: child.stdout });
    const limits = new Promise<{ primary: Window | null; secondary: Window | null }>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('Codex did not say what is left of its window.')), 20_000);
      child.once('error', reject);
      answers.on('line', (line) => {
        const { id, result } = JSON.parse(line) as { id?: number; result?: { rateLimits: Record<'primary' | 'secondary', Window | null> } };
        if (id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
        } else if (id === 2) {
          clearTimeout(late);
          if (result) resolve(result.rateLimits);
          else reject(new Error('Codex did not say what is left of its window.'));
        }
      });
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'task_monki', title: 'Task Monki', version: '1' }, capabilities: { experimentalApi: true } } });
    const windows = Object.values(await limits).filter((window): window is Window => typeof window?.usedPercent === 'number');
    const fiveHours = windows.find(({ windowDurationMins }) => windowDurationMins === 300);
    if (!fiveHours) throw new Error('Codex names no five-hour window, so no turn starts.');
    if (fiveHours.usedPercent > MOST_OF_WINDOW || windows.some(({ usedPercent }) => usedPercent >= 95)) throw new Error(`Codex has used ${fiveHours.usedPercent}% of its five hours, so no turn starts.`);
  } finally {
    child.kill();
  }
}
interface Window { usedPercent: number; windowDurationMins: number | null }

function print(result: Result, scenario: Scenario): void {
  const { held, failed, manner, refused } = judge(result, scenario);
  console.log([
    held ? 'ok  ' : 'FAIL', scenario.id, result.voice, result.fresh ? 'fresh' : 'goes on', `${result.seconds} s`, result.calls.map(({ name, ok }) => `${name}${ok ? '' : '✗'}`).join(' '),
    ...(held ? [] : [`failed: ${JSON.stringify(failed)}`]), ...(manner.length ? [`manner: ${manner.join(', ')}`] : []), ...(refused.length ? [`refused: ${refused.join(' | ')}`] : [])
  ].join('  '));
}

function summarize(results: ReadonlyArray<{ result: Result; scenario: Scenario }>, { voice, life, only }: ReturnType<typeof readOptions>): void {
  const verdicts = results.map(({ result, scenario }) => judge(result, scenario));
  const held = verdicts.filter((verdict) => verdict.held).length;
  const refused = verdicts.reduce((sum, verdict) => sum + verdict.refused.length, 0);
  const wrongLanguage = verdicts.filter(({ manner }) => manner.includes('language')).length;
  const average = (values: number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length));
  console.log(`\n${held} of ${results.length} held. Wrong language: ${wrongLanguage}. Other faults of manner: ${verdicts.filter(({ manner }) => manner.some((fault) => fault !== 'language')).length}. Refused calls: ${refused}.`);
  for (const [name, fresh] of [['Fresh', true], ['Going on', false]] as const) {
    const turns = results.map(({ result }) => result).filter((result) => result.fresh === fresh && result.tokens.length > 0);
    if (turns.length) console.log(`${name}: ${turns.length} turns, ${average(turns.map(({ tokens }) => tokens[0]!))} tokens in the first call, ${average(turns.map(({ tokens }) => tokens.at(-1)!))} in the last, ${average(turns.map(({ seconds }) => seconds))} s.`);
  }
  if (!life && !only) process.exitCode = held >= VOICES[voice].passes && wrongLanguage === 0 ? 0 : 1;
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
