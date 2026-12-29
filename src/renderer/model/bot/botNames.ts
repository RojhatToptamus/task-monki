import type { BotPage, BotRef, BotWorkRow } from '../../../shared/bot';
import { botHasProject } from '../../../shared/bot';
import type { AnswerFacts } from '../../../shared/botReferences';

export interface NameSources {
  tasks: ReadonlyArray<{ taskId: string; title: string; repositoryId: string }>;
  projects: ReadonlyArray<{ id: string; name: string }>;
}

/** What a bot's words can name, by its present name: the tasks and projects that are the bot's to see. */
export function answerFacts({ bot, refs, work }: Pick<BotPage, 'bot' | 'refs' | 'work'>, { tasks, projects }: NameSources): AnswerFacts {
  const taskOf = new Map(tasks.map((task) => [task.taskId, task]));
  const projectOf = new Map(projects.map((project) => [project.id, project]));
  return {
    refs,
    openTasks: [...work.needs, ...work.now, ...work.next].map(({ taskId, title }) => ({ id: taskId, title })),
    find: (ref) => {
      const [title, project] = ref.kind === 'PULL_REQUEST' ? [`pull request ${ref.number}`, ref.repositoryId]
        : ref.kind === 'PROJECT' ? [projectOf.get(ref.id)?.name, ref.id] : [taskOf.get(ref.id)?.title, taskOf.get(ref.id)?.repositoryId];
      // No page here shows a pull request by its number, so it is words and no link.
      return title !== undefined && project !== undefined && botHasProject(bot, project) ? { title, ...(ref.kind === 'PULL_REQUEST' ? { gone: true as const } : {}) } : undefined;
    }
  };
}

export function rowOf({ work }: Pick<BotPage, 'work'>, taskId: string): BotWorkRow | undefined {
  return [...work.needs, ...work.now, ...work.next, ...work.today].find((row) => row.taskId === taskId);
}

export const nameOfRef = (facts: AnswerFacts) => (ref: BotRef) => facts.find(ref)?.title;
