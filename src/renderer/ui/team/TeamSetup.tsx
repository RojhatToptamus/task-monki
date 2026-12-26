import { teamGitHostOf, type TeamView } from '../../../shared/teamAdmin';
import type { SetupRow } from '../../model/teamSetup';
import { SettingsRow, SettingsSubsection } from '../SettingsPane';
import type { OpenHubPage } from './TeamGitHub';
import { Button } from '../../parts/Button';

/**
 * A team's setup, at the top of its section for its owners and admins until every row is done:
 * GitHub, a runner, what pays for AI turns and someone else in the team. Each row states its fact,
 * read from the hub; an open one is in the waiting ink with its one step. Register runner and Invite
 * press the section's own button below, so each has one behaviour wherever it
 * starts; GitHub is the hub's Connect GitHub trip; AI access is chosen in Settings › Agents.
 */
export function TeamSetup({ rows, team, press, openHubPage, openAgents }: {
  rows: readonly SetupRow[];
  team: TeamView;
  press: { runner(): void; people(): void };
  openHubPage: OpenHubPage;
  openAgents?: () => void;
}) {
  const step = (row: SetupRow): { label: string; run(): void } | undefined => {
    if (row.done || row.waits) return undefined;
    switch (row.step) {
      // The hub's one trip: GitHub installs the App or adds repositories to it, and the hub connects it to the team.
      case 'github': return { label: teamGitHostOf(team, 'GITHUB')?.connection ? 'Add on GitHub' : 'Connect GitHub', run: () => void openHubPage('github-connect', team.organizationId) };
      // A registered runner that is away is started where it runs: nothing here starts it.
      case 'runner': return team.runners.length === 0 ? { label: 'Register runner', run: press.runner } : undefined;
      case 'ai': return openAgents ? { label: 'Choose', run: openAgents } : undefined;
      case 'people': return { label: 'Invite', run: press.people };
    }
  };
  return (
    <SettingsSubsection title="Setup">
      <div className="tm-settings__list">
        {rows.map((row) => {
          const action = step(row);
          return (
            <SettingsRow key={row.step} label={row.label}
              description={<span className={row.done ? undefined : 'tm-team-word--waiting'}>{row.fact}</span>}>
              {action ? <Button onPress={action.run}>{action.label}</Button> : null}
            </SettingsRow>
          );
        })}
      </div>
    </SettingsSubsection>
  );
}
