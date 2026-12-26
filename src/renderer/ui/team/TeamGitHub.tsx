import { useState } from 'react';
import type { ConnectableInstallation, MyGitHost, TeamGitHost, TeamView } from '../../../shared/teamAdmin';
import type { TeamHubPage } from '../../../shared/teamHub';
import type { HubClient } from '../../api/hubClient';
import { clockOrDay } from '../../model/formatting';
import { gitHubInstallationPageToOpen, repositoryReachView } from '../../model/gitHostLink';
import { emptyRepositoriesNote, repositoryCount } from '../../model/teamRepositories';
import { Menu } from '../../parts/Menu';
import { ConfirmDialog } from '../../parts/Dialog';
import { Presence } from '../../parts/presence';
import { SettingsRow, SettingsSubsection } from '../SettingsPane';
import { StackedLabel } from '../../parts/stackedLabel';
import { Chip } from '../../parts/State';
import { useReadAgainOnReturn } from '../useReadAgainOnReturn';
import { ActionButton } from '../../parts/Button';
import { ActionError } from '../../parts/Notice';
import { useAction } from '../../parts/useAction';
import type { TeamRepositoryLists } from './useTeamRepositories';
import { unseen } from '../../parts/piece';

/**
 * Opens one of the hub's pages: on the desktop in the system browser, in the browser app in place.
 * Connect GitHub names the team the installation is connected to.
 */
export type OpenHubPage = (page: TeamHubPage, organizationId?: string) => Promise<void>;

/**
 * The person's GitHub account: a Runner task's pull request opens as them, through the
 * hub's GitHub App, so they link it before delivering. Linking happens on the hub's page, in a
 * browser; unlinking ends their authorization of the App on GitHub.
 */
export function GitHubAccountRow({ github, openHubPage, unlink, onError }: {
  github: MyGitHost;
  openHubPage: OpenHubPage;
  unlink(): Promise<unknown>;
  onError(message: string | undefined): void;
}) {
  const unlinking = useAction();
  const linked = github.account && !github.relinkNeeded ? github.account : undefined;
  // The Account pane says why a step on the link did not work.
  const run = async (work: () => Promise<unknown>) => {
    onError(undefined);
    try {
      await work();
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'That did not work.');
    }
  };
  return (
    <SettingsRow label="GitHub" description={linked ? `Linked as @${linked.login}` : github.relinkNeeded ? 'Link expired' : 'Not linked'}>
      {linked ? (
        <ActionButton action={unlinking} className="outline-button" label="Unlink" busyLabel="Unlinking…" onRun={() => run(unlink)} />
      ) : (
        // A step among the account's rows, not the pane's one primary; New task sends the person to it.
        <button type="button" className="outline-button" data-next-step onClick={() => void run(() => openHubPage('github-link'))}>Link GitHub</button>
      )}
    </SettingsRow>
  );
}

/** An installation GitHub stopped having, and when the hub found out: why the team is not connected. */
function lostWords(lost: TeamGitHost['lost']): string | undefined {
  if (!lost) return undefined;
  const when = clockOrDay(lost.at);
  return `Uninstalled from ${lost.accountLogin} on GitHub${when ? ` ${when.today ? 'at' : 'on'} ${when.text}` : ''}`;
}

/**
 * One team's GitHub installation of the hub's App: which repositories the team works in
 * is chosen on GitHub's own installation screen. Owners and admins connect it in one step, which
 * reads the installations GitHub lets them connect, on their own account or an organization they
 * own. With none, or without a GitHub link, it is one trip through the hub's Connect GitHub page:
 * GitHub installs or configures the App, links their account, and the hub connects the installation
 * to this team. One connects at once; several are offered by account, with installing on another.
 * One that waits on single sign-on or the organization's approval gets its own row, with the
 * condition's chip and its one action, and is not in the menu. Disconnect… confirms first. Owners
 * and admins see how many of the team's repositories they reach (`repositories`), or why there
 * are none, and Choose repositories opens the installation's page on GitHub in a new tab, or the
 * system browser; coming back, Task Monki reads the team's list from GitHub again.
 */
export function TeamGitHub({ team, github, repositories, openHubPage, change }: {
  team: TeamView;
  /** The team's connection to GitHub (`teamGitHostOf`). */
  github: TeamGitHost;
  /** The team's list as the reader sees it, read for owners and admins (`useManagedTeamRepositories`). */
  repositories: TeamRepositoryLists;
  openHubPage: OpenHubPage;
  change(work: (client: HubClient) => Promise<unknown>): Promise<void>;
}) {
  const [choices, setChoices] = useState<ConnectableInstallation[]>();
  const [waiting, setWaiting] = useState<ConnectableInstallation[]>([]);
  const [disconnecting, setDisconnecting] = useState(false);
  // One step on the installation at a time; why the last failed stands under the rows.
  const steps = useAction();
  const busy = Boolean(steps.running);
  const organizationId = team.organizationId;
  const manages = team.role !== 'member';
  const installation = github.connection;
  const act = (work: (client: HubClient) => Promise<unknown>) => steps.run(() => change(work));
  const install = () => openHubPage('github-connect', organizationId);
  const connect = () => void act(async (client) => {
    const offered = await client.githubInstallations(organizationId);
    const ready = offered.filter((candidate) => !candidate.reach);
    setWaiting(offered.filter((candidate) => candidate.reach));
    if (offered.length === 0) return install();
    if (offered.length === 1 && ready.length === 1) return client.connectGitHub(organizationId, ready[0]!.installationId);
    // Those ready, and installing on another account, which is all the menu holds while every one waits.
    setChoices(ready);
    return undefined;
  });
  // Once connected, what waited to be connected is no longer a step.
  const blocked = installation ? [] : waiting;
  const page = gitHubInstallationPageToOpen(github.choosePage);
  const list = repositories.lists?.[0];
  const count = list && !list.empty ? repositoryCount(list.repositories.length) : undefined;
  const readAgain = useReadAgainOnReturn(() => repositories.reload([organizationId]));
  const chooseRepositories = () => {
    readAgain();
    window.open(page, '_blank', 'noopener,noreferrer');
  };

  return (
    <SettingsSubsection title="GitHub">
      <div className="tm-settings__list">
        <SettingsRow label="Installation" description={installation ? `On ${installation.accountLogin}` : lostWords(github.lost) ?? 'Not connected'}>
          {!manages ? null : installation ? (
            <button type="button" className="outline-button" disabled={busy} onClick={() => setDisconnecting(true)}>Disconnect…</button>
          ) : (
            // One step: it opens a menu only when the account has several installations to choose from.
            <Menu label="Connect GitHub" side="bottom" look="outline" disabled={busy}
              open={Boolean(choices)} onOpenChange={(open) => { if (open) connect(); else setChoices(undefined); }}
              trigger={<StackedLabel shown={steps.state().pending ? 'Connecting…' : 'Connect GitHub'} labels={['Connect GitHub', 'Connecting…']} centred />}
              items={[
                ...(choices ?? []).map((choice) => ({ label: choice.accountLogin, onSelect: () => void act((client) => client.connectGitHub(organizationId, choice.installationId)) })),
                { label: 'Install on another account', separated: Boolean(choices?.length), onSelect: () => void act(install) }
              ]} />
          )}
        </SettingsRow>
        {/* The reader's own GitHub link is their Account's, never a row of the team's. */}
        {installation && manages && list?.empty !== 'NOT_LINKED' ? (
          <SettingsRow label={count ?? 'Repositories'} description={list?.empty ? emptyRepositoriesNote([list], () => false).words : repositories.error}>
            {page ? <button type="button" className="outline-button" disabled={busy} onClick={chooseRepositories}>Choose repositories</button> : null}
          </SettingsRow>
        ) : null}
        {blocked.map((candidate) => {
          const view = repositoryReachView(candidate.reach, { provider: 'GITHUB', owner: candidate.accountLogin });
          return view ? (
            <SettingsRow key={candidate.installationId} label={candidate.accountLogin}>
              {/* The chip beside the one step that resolves it, as the GitHub card groups its steps. */}
              <div className="tm-settings__steps">
                <Chip tone="action" label={view.label} />
                <span {...unseen}>{view.words}</span>
                {view.action ? (
                  <button type="button" className="outline-button" onClick={() => void window.open(view.action!.url, '_blank', 'noopener,noreferrer')}>
                    {view.action.label}
                  </button>
                ) : null}
              </div>
            </SettingsRow>
          ) : null;
        })}
      </div>
      <ActionError error={steps.error} />
      <Presence>{disconnecting ? (
        <ConfirmDialog
          title={`Disconnect GitHub from ${team.organizationName}?`}
          body="The team's runners can no longer reach its repositories on GitHub."
          confirmLabel="Disconnect GitHub"
          onCancel={() => setDisconnecting(false)}
          onConfirm={() => {
            setDisconnecting(false);
            void act((client) => client.disconnectGitHub(organizationId));
          }}
        />
      ) : null}</Presence>
    </SettingsSubsection>
  );
}
