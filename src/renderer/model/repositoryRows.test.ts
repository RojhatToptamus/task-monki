import { describe, expect, it } from 'vitest';
import type { Repository } from '../../shared/contracts';
import type { GitHubRepositoryRow } from '../../shared/gitHost';
import { defaultPlace, placeKey, repositoryRows, rowNotes, rowPlaces, THIS_COMPUTER_PLACE } from './repositoryRows';
import type { RunnerSource } from './runnerTask';

const gitHubRow = (id: number, owner: string, name: string, canPush = true): GitHubRepositoryRow => ({ id: `github:${id}`, owner, name, canPush });
const record = (fields: Partial<Repository> & Pick<Repository, 'id' | 'kind' | 'name'>): Repository => ({
  path: `/work/${fields.name}`, status: 'AVAILABLE', remotes: [], createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', ...fields
});
const runner = (hostId: string, organizationId: string, state: RunnerSource['state'] = 'ONLINE'): RunnerSource => ({ hostId, organizationId, name: hostId, state });
const runners = [runner('build-01', 'org-acme', 'OFFLINE'), runner('build-02', 'org-acme'), runner('globex-01', 'org-globex')];

describe('New task\'s repository rows ', () => {
  const widgets = gitHubRow(11, 'acme', 'widgets');
  const rows = repositoryRows({
    repositories: [
      record({ id: 'rec-scratch', kind: 'FOLDER', name: 'scratch' })
    ],
    teams: [
      { organizationId: 'org-acme', repositories: [{ ...widgets, setup: false }, { ...gitHubRow(12, 'acme', 'gadgets', false), setup: false }] },
      { organizationId: 'org-globex', repositories: [{ ...widgets, setup: false }] }
    ]
  });
  const row = (key: string) => rows.find((candidate) => candidate.key === key)!;

  it('lists a team\'s repository once, on its first team\'s runners, and never on this computer', () => {
    expect(rows.map((candidate) => candidate.key)).toEqual(['github:12', 'github:11', 'rec-scratch']);
    expect(row('github:11')).toMatchObject({ team: { organizationId: 'org-acme' } });
    for (const thisComputer of [true, false]) {
      expect(rowPlaces(row('github:11'), { thisComputer, runners }).map(placeKey)).toEqual(['build-01', 'build-02']);
    }
  });

  it('never offers a runner for a folder, whatever runners the person\'s teams have', () => {
    expect(rowPlaces(row('rec-scratch'), { thisComputer: true, runners }).map(placeKey)).toEqual([THIS_COMPUTER_PLACE]);
    expect(rowPlaces(row('rec-scratch'), { thisComputer: false, runners })).toEqual([]);
    const missing = repositoryRows({ repositories: [record({ id: 'rec-gone', kind: 'FOLDER', name: 'gone', status: 'MISSING' })] })[0]!;
    expect(rowPlaces(missing, { thisComputer: true, runners })).toEqual([]);
  });

  it('opens on the place remembered while it is offered, else This computer, else the first runner online', () => {
    const places = rowPlaces(row('github:11'), { thisComputer: true, runners });
    expect(defaultPlace(places, 'build-01')).toBe('build-01');
    expect(defaultPlace(rowPlaces(row('rec-scratch'), { thisComputer: true, runners }), 'gone-01')).toBe(THIS_COMPUTER_PLACE);
    expect(defaultPlace(rowPlaces(row('github:12'), { thisComputer: true, runners }), undefined)).toBe('build-02');
  });

  it('says whose each row is: its team where rows span teams, Local only, and Read only', () => {
    const teams = new Map([['org-acme', 'Acme'], ['org-globex', 'Globex']]);
    expect(rowNotes(row('github:11'), { teams, oneTeam: false })).toEqual(['Acme']);
    expect(rowNotes(row('github:12'), { teams, oneTeam: false })).toEqual(['Acme', 'Read only']);
    expect(rowNotes(row('rec-scratch'), { teams, oneTeam: false })).toEqual(['Local only']);
  });

  it('names a folder by the remote it delivers through, and calls one on no Git host Local only', () => {
    const remotes = (...urls: string[]): Repository['remotes'] => urls.map((url, index) => ({ name: index === 0 ? 'origin' : `other-${index}`, url, direction: 'fetch' }));
    const folders = repositoryRows({
      repositories: [
        record({ id: 'rec-github', kind: 'FOLDER', name: 'widgets', remotes: remotes('https://github.com/acme/widgets.git') }),
        record({ id: 'rec-both', kind: 'FOLDER', name: 'tools', remotes: remotes('https://git.example.test/acme/tools.git', 'https://gitlab.com/acme/platform/tools.git') }),
        record({ id: 'rec-elsewhere', kind: 'FOLDER', name: 'notes', remotes: remotes('https://git.example.test/acme/notes.git') })
      ]
    });
    const notes = (key: string) => rowNotes(folders.find((candidate) => candidate.key === key)!, { oneTeam: true });
    expect(folders.find((candidate) => candidate.key === 'rec-github')).toMatchObject({ owner: 'acme' });
    expect(notes('rec-elsewhere')).toEqual(['Local only']);
    expect(folders.find((candidate) => candidate.key === 'rec-both')).toMatchObject({ owner: 'acme/platform' });
  });
});
