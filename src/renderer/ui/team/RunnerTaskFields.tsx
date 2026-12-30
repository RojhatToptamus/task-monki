import type { ReactNode } from 'react';
import { repositoryDisplayPath } from '../../model/repositories';
import { oneTeamRows, placeKey, rowNotes, type RepositoryRow, type TaskPlace } from '../../model/repositoryRows';
import { runnerAwayWords } from '../../model/team';
import { FieldError } from '../../parts/Field';
import { Select } from '../../parts/Select';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';

/** One placeholder for the description a task's agent reads, wherever it is written. */
export const TASK_DESCRIPTION_PLACEHOLDER = 'What the agent should do';

/**
 * Where a task goes, as a sentence whose words are its choices. The project: one list, This computer's rows and the teams'
 * merged by `github:<id>`, each named by its owner on GitHub or its folder, and whose it is: its team, where the rows are not
 * all one team's, or Local only; and Read only where GitHub lets the person not push. Then what new work starts from, where it
 * runs (This computer or one of the repository's team's runners), the team that will see it, and its name. A place no longer offered
 * stays chosen, and holds Create.
 */
export function TaskPlaceWords({ rows, teams, rowKey, onRowChange, onNewProject, sharedWith, base, baseProblem, name, places, place, placeHeld, onPlaceChange, disabled }: {
  /** The repositories the person may create a task in: This computer's and their teams'. */
  rows: readonly RepositoryRow[];
  /** Each of the person's teams by id. */
  teams?: ReadonlyMap<string, string>;
  rowKey: string | undefined;
  onRowChange(rowKey: string): void;
  /** Makes a project on This computer; absent where the task cannot go there. */
  onNewProject?: (() => void) | undefined;
  /** The team that will see the task, where it runs on one of the team's runners. */
  sharedWith?: ReactNode;
  /** What new work in it starts from. */
  base?: ReactNode;
  /** What became of that base. */
  baseProblem?: string | undefined;
  /** What it will be called. */
  name?: ReactNode;
  places: readonly TaskPlace[];
  place: string | undefined;
  /** The choice of the place stands whatever there is, because the form opened before it was known. */
  placeHeld: boolean;
  onPlaceChange(placeKey: string): void;
  disabled: boolean;
}) {
  const oneTeam = oneTeamRows(rows);
  const quiet = (words: string) => <Text tone="quiet">{words}</Text>;
  // While the lists load the project says nothing: the form's reason says why it waits.
  return (
    <Stack gap="lines">
      <Text block>
        {quiet('In ')}<Select label="Project" word value={rowKey ?? ''} finds disabled={disabled || rows.length === 0} onChange={onRowChange}
          {...(onNewProject ? { step: { label: 'New project…', onPress: onNewProject } } : {})}
          placeholder="a project"
          options={rows.map((row) => {
            const folder = row.local?.repository.path;
            const notes = rowNotes(row, { ...(teams ? { teams } : {}), oneTeam });
            return {
              value: row.key, label: row.name, note: notes.length ? notes.join(', ') : folder ? repositoryDisplayPath(folder) : row.owner ?? '',
              finds: folder ?? `${row.owner}/${row.name}`
            };
          })} />
        {base ? <>{quiet(' from ')}{base}</> : null}
        {places.length > 1 || placeHeld ? <>{quiet(', on ')}<Select label="Runs on" word value={place ?? ''} disabled={disabled || places.length === 0} onChange={onPlaceChange} placeholder="a runner"
          options={places.map((option) => ({
            value: placeKey(option),
            label: option.kind === 'THIS_COMPUTER' ? 'This computer' : runnerAwayWords({ ...option.runner, lastSeenAt: option.runner.lastSeenAt ?? null }) ?? option.runner.name
          }))} /></> : null}
        {sharedWith ? <>{quiet(', shared with ')}{sharedWith}</> : null}{name ? <>{quiet(', ')}{name}</> : null}{quiet('.')}
      </Text>
      <FieldError>{baseProblem}</FieldError>
    </Stack>
  );
}
