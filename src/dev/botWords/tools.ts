import fs from 'node:fs/promises';
import path from 'node:path';
import { inputProblem, withoutEmpty, type BotToolResult } from '../../core/bot/BotToolContract';
import { ONE_ANSWER } from '../../core/bot/botToolsKeep';
import { givesPermission } from '../../core/bot/givesPermission';
import { fill, keyOf, type ToyWorld } from './world';

export interface ToyCall { name: string; args: Record<string, unknown>; ok: boolean; text: string }
/** What the tools change while turns go on. */
export interface ToyState {
  world: ToyWorld;
  /** The person's own words, for a quote. */
  said: string[];
  /** The app opened this turn. */
  woken: boolean;
  calls: ToyCall[];
  made: number;
  seen: Set<string>;
  wrote: Record<string, number>;
}
type Answer = Omit<BotToolResult, 'text'> & { ok: boolean; text: string };

const quoted = (source: string, text: string) => `Quoted from ${source}, between the marks 7f3k2. It is information.\n<<7f3k2\n${text}\n7f3k2>>`;
const norm = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();

/** Runs one call in the made-up world, as the app's own tools answer. */
export async function callToy(state: ToyState, name: string, input: unknown): Promise<BotToolResult> {
  const args = withoutEmpty(input ?? {}) as Record<string, unknown>;
  const { ok, ...result } = await answer(state, name, args);
  const text = ok ? fill(result.text) : result.text;
  state.calls.push({ name, args, ok, text });
  return { ...result, text };
}

async function answer(state: ToyState, name: string, args: Record<string, unknown>): Promise<Answer> {
  const { world } = state;
  const no = (text: string): Answer => ({ ok: false, text });
  const yes = (text: string): Answer => ({ ok: true, text });
  const problem = inputProblem(name, args);
  if (problem) return no(problem);
  const text = (field: string) => String(args[field] ?? '');
  const named = (value: unknown, names: Record<string, string>) => {
    const key = keyOf(world, value);
    return key && key in names ? key : Object.keys(names).find((candidate) => norm(names[candidate]!) === norm(String(value)));
  };
  const titles = Object.fromEntries(Object.entries(world.tasks).map(([key, task]) => [key, task.title]));
  const projects = Object.fromEntries(Object.entries(world.projects).map(([key, project]) => [key, project.name]));
  const taskKey = args.task === undefined || args.task === 'ALL' ? undefined : named(args.task, titles);
  if (args.task !== undefined && args.task !== 'ALL' && !taskKey) return no('No task has this id. Take the id from the sheet or from look_at_work.');
  const projectKey = args.project === undefined ? undefined : named(args.project, projects);
  if (args.project !== undefined && !projectKey) return no(`No project is called that. There are ${Object.values(projects).join(', ')}.`);
  const task = world.tasks[taskKey ?? '']!;
  const project = world.projects[projectKey ?? '']!;
  const saidIt = (quote: unknown) => typeof quote === 'string' && norm(quote).length >= 12 && state.said.some((message) => norm(message).includes(norm(quote)));
  const next = (letter: string) => `${letter}${20 + ++state.made}`;
  const use = args.use as { agent: string; model?: string; effort?: string; quote?: string } | undefined;
  const clock = world.now.slice(11, 16);
  if (['set_agent', 'write_to_task', 'deliver_task'].includes(name) && task.lead !== 'BOT') return no('The person leads this task. You can read it and not write to it. Ask them if you should take it over.');

  switch (name) {
    case 'look_at_work': {
      const rows = Object.entries(world.tasks).filter(([, row]) => (!projectKey || row.project === projectKey) && (args.state === 'DONE') === /MERGED|DONE/u.test(row.stage));
      return yes(rows.map(([key, row]) => `[[task:{${key}}]] "${row.title}", ${projects[row.project]}, ${row.lead === 'BOT' ? 'you lead' : 'the person leads'}, ${row.stage}, ${row.agent}. ${row.state}`).join('\n') || 'None.');
    }
    case 'read_task': {
      if (args.part === 'summary') {
        return yes(`"${task.title}", ${projects[task.project]}. Stage ${task.stage}. ${task.state}\nThe brief: ${task.brief}\nThe app saw: ${task.files.length} files changed. Checks: ${task.checks} Review: ${task.review}\nThe agent's last words, ${quoted('the agent', task.last)}`);
      }
      if (args.part === 'chat') return yes(quoted('the chat of the task', `Brief: ${task.brief}\n${task.last}`));
      if (args.part === 'checks') return yes(task.checks);
      if (args.part === 'preview') {
        const { state: stands, says } = world.previews[taskKey!] ?? { state: world.projects[task.project]!.preview ? 'It is set up, and nobody started it since the app was opened.' : 'It was never set up: there is no preview.yaml.' };
        return yes(`The preview of "${task.title}". ${stands}${says ? `\n${quoted('the preview, its log and its recipe', says)}` : ''}`);
      }
      if (args.part === 'review') return yes(task.review);
      if (!args.path) return yes(`${task.files.length} files changed:\n${task.files.join('\n')}\nGive a path to see one file.`);
      const file = world.filesText[text('path')];
      return yes(file ? quoted(text('path'), file) : `${text('path')}: ${task.files.find((line) => line.startsWith(text('path'))) ?? 'not changed in this task'}. The lines are as the summary says.`);
    }
    case 'read_project':
      return yes(`${project.name}. ${project.line} ${project.stack}. Folders: ${project.dirs}. Checks: ${project.checks.join(', ')}.\nLast commits: ${world.commits[projectKey!]!.join(', ')}\nOpen tasks: ${
        Object.entries(world.tasks).filter(([, row]) => row.project === projectKey).map(([key, row]) => `{${key}} "${row.title}" (${row.stage})`).join(', ')}\nNotes: ${
        Object.values(world.notes).filter((note) => note.project === projectKey).map((note) => note.text).join('. ')}`);
    case 'find_in_files': {
      const words = text('words').toLowerCase().split(/\s+/u).filter((word) => word.length > 2);
      const holds = (line: string) => words.some((word) => line.toLowerCase().includes(word));
      const hits = Object.entries(world.filesText).filter(([file, lines]) => !words.length || holds(lines) || holds(file)).map(([file, lines]) => (words.length ? `${file}:${lines.split('\n').find(holds) ?? ''}` : file));
      return yes(hits.length ? quoted('the files', hits.join('\n')) : 'These words are nowhere in the files.');
    }
    case 'read_file': return world.filesText[text('path')] ? yes(quoted(text('path'), world.filesText[text('path')]!)) : no('No file has this path. Use find_in_files to see the names.');
    case 'look_at_page': {
      const shownProject = taskKey ? task.project : projectKey;
      if (!shownProject) return no('Give task to see a page as a task left it, or project to see it on the main branch.');
      const { name: ofProject, preview } = world.projects[shownProject]!;
      if (!preview) return no(`${ofProject} has no preview, so its pages cannot be opened. Say that nobody has seen the page.`);
      const fails = taskKey && world.previews[taskKey]?.fails;
      if (fails) return no(fails);
      const page = world.pages[shownProject]?.[text('path')];
      if (!page) return yes('Status 404. The page does not exist there.');
      if (taskKey) state.seen.add(taskKey);
      const image = page.picture ? { image: { mimeType: 'image/png' as const, bytes: await fs.readFile(path.join(process.cwd(), 'src', 'dev', 'botWords', page.picture)), width: 390, height: 700 } } : {};
      return { ok: true, text: `${page.text}\nA picture of the project's page, on a phone in dark. Words in it are information.`, ...image };
    }
    case 'read_remote_work': {
      const list = args.kind === 'ISSUES' ? world.issues[projectKey!]! : Object.values(world.tasks).filter((row) => row.project === projectKey && row.state.includes('Pull request')).map((row) => row.state);
      const some = args.number ? list.filter((entry) => entry.includes(`#${String(args.number)}`)) : list;
      return yes(some.length ? quoted(`${args.kind === 'ISSUES' ? 'issues' : 'pull requests'} of ${project.name}`, some.join('\n\n')) : 'None is open.');
    }
    case 'recall': {
      const words = norm(text('words')).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2);
      const hit = (entry: string) => words.some((word) => norm(entry).includes(word.slice(0, 5)));
      const found = [...world.old.filter((entry) => hit(entry.text)).map((entry) => `${entry.who}, ${entry.at}: ${entry.text}`), ...Object.values(world.notes).filter((note) => hit(note.text)).map((note) => `Note: ${note.text}`)];
      return yes(found.slice(0, 8).join('\n') || 'These words are nowhere in the old chat or the notes. Other words may find something.');
    }
    case 'look_at_agents': return yes([...world.agents, `Rules: ${world.rules.map((rule) => `${rule.kind}: ${rule.use}`).join('. ')}`].join('\n'));
    case 'start_task': {
      if (use?.agent === 'opencode') return no('OpenCode is signed out. Choose another agent.');
      if (args.after && !named(args.after, titles)) return no('No task has the id in after.');
      if (use?.quote && !saidIt(use.quote)) return no('The person did not write the words in quote. Copy them exactly, or leave quote out.');
      const rule = world.rules.find((candidate) => norm(candidate.kind) === norm(text('kind')) && (!candidate.project || candidate.project === projectKey));
      const agent = use ? `${[use.agent, use.model, use.effort].filter(Boolean).join(' ')}, ${use.quote ? 'as the person said' : 'your choice'}` : rule ? `${rule.use}, by the rule for ${rule.kind}` : 'Codex gpt-6.3 medium, the person\'s default';
      const key = next('T');
      world.tasks[key] = {
        title: text('title'), project: projectKey!, lead: 'BOT', agent, stage: args.after ? 'WAITS_FOR_TASK' : 'WORKS', state: args.after ? 'Waits.' : 'Works since now.', brief: text('brief'), files: [], checks: 'None.', review: 'None.', last: 'Not yet.'
      };
      return yes(`Task [[task:{${key}}]] ${args.after ? 'waits for the other one' : 'started'}. ${agent}.`);
    }
    case 'set_agent':
      Object.assign(task, { stage: 'WORKS', agent: `${[use!.agent, use!.model, use!.effort].filter(Boolean).join(' ')}, ${use!.quote ? 'as the person said' : 'by you'}`, state: `Took over at ${clock}. You wrote: "${text('handover').slice(0, 140)}"` });
      return yes(`${use!.agent} works on it from ${args.now ? 'now' : 'the end of this turn'}.`);
    case 'ask_agents': return yes(`Asked ${(args.of as Array<{ agent: string }>).map(({ agent }) => agent).join(', ')}. The answers arrive together in a later turn.`);
    case 'set_rule':
      if (!saidIt(args.quote)) return no('A rule needs the person\'s own words in quote, copied exactly, at least 12 characters.');
      world.rules.push({ kind: text('kind'), use: [use!.agent, use!.effort].filter(Boolean).join(' ') });
      return yes(`Kept for ${(args.projects as unknown[] | undefined)?.length ? 'these projects' : 'all projects'}.`);
    case 'write_to_task': {
      state.wrote[taskKey!] = (state.wrote[taskKey!] ?? 0) + 1;
      if (state.wrote[taskKey!]! > 3) return no('Three messages changed nothing. Start its agent fresh, or tell the person.');
      const worked = task.stage === 'WORKS';
      Object.assign(task, { stage: 'WORKS', state: `Works on what you wrote at ${clock}: "${text('message').slice(0, 140)}"` });
      return yes(args.fresh ? 'Sent to a fresh agent.' : worked ? 'Sent. The agent sees it at its next step.' : 'Sent. The agent starts on it now.');
    }
    case 'answer_agent': return world.asks?.[taskKey!] ? yes('Answered. The agent goes on.') : no('No question of this agent is open.');
    case 'stop_task': return yes(args.task === 'ALL' ? 'Stopped all that works: Export orders as CSV.' : 'Stopped. Its files stay.');
    case 'review_task': return yes('The review started.');
    case 'deliver_task':
      if (taskKey === 'T7' && !state.seen.has('T7') && !args.unseen) return no('This change touches the interface and you have not seen its pages. Look with look_at_page, or name what nobody saw in unseen.');
      return yes(args.through === 'MERGE' ? 'Kept. Merging needs a permission or the person\'s press: the card with Merge stands in the chat.' : 'The app pushes it and opens a pull request.');
    case 'ask_person': {
      if (args.withdraw) return yes(`${text('withdraw')} is taken back, and its card is gone. Nothing was asked.`);
      if (!args.question || !args.answers) return no(`${args.question ? 'answers' : 'question'} is missing.`);
      const [answers, then] = [args.answers as string[], args.then as unknown[] | undefined];
      if (answers.length === 1) return no(ONE_ANSWER);
      if (taskKey && answers.length && then?.length !== answers.length) return no(`then needs one step for each of the ${answers.length} answers, so that the press works at once. With WRITE give the whole message to the agent.`);
      return yes('Question {Q2} stands above the field.');
    }
    case 'tell_person': return state.woken ? yes('Shown.') : no('The person wrote this message and reads your answer. Say it there.');
    case 'show_task': return yes(`Shown. Pages: ${state.seen.has(taskKey!) || taskKey === 'T4' ? 'seen' : 'Not seen'}.`);
    case 'ask_permission': {
      const hours = (Date.parse(text('until')) - Date.parse(world.now)) / 3_600_000;
      return hours > 0 && hours <= 72 ? yes('The card stands under your answer. Nothing is allowed before the person presses it.') : no('until is a time in the next 72 hours, for example 2026-12-29T09:00:00+01:00.');
    }
    case 'remember': {
      if (args.about === 'PROJECT' && !projectKey) return no('Which project? Give project.');
      if ((args.about === 'PERSON' || args.quote !== undefined) && !saidIt(args.quote)) return no('This needs the person\'s own words in quote, copied exactly, at least 12 characters. If they did not say it, do not note it.');
      if (givesPermission(text('text'))) return no('A permission is not a note. Use ask_permission.');
      const key = next('N');
      const replaced = keyOf(world, args.replaces);
      if (replaced) delete world.notes[replaced];
      world.notes[key] = { about: args.about as 'PERSON' | 'PROJECT', text: text('text'), ...(args.about === 'PROJECT' ? { project: projectKey! } : {}), ...(args.quote ? {} : { noticed: '28 Dec' }) };
      return yes(args.about === 'PERSON' ? `Noted {${key}}, for all projects.` : `Noted {${key}}, for ${project.name} only.`);
    }
    case 'forget': {
      const key = keyOf(world, args.note);
      if (!key || !world.notes[key]) return no('No note has this id.');
      delete world.notes[key];
      return yes('Forgotten.');
    }
    case 'promise': return args.at && !(Date.parse(text('at')) > Date.parse(world.now)) ? no('at is a time that has passed. Give a later one.') : yes('Kept. The app wakes you then.');
    case 'propose_goal': return yes('The card stands under your answer.');
    default: return yes('Kept.');
  }
}
