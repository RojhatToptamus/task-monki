import { expect, it } from 'vitest';
import { worktreeSetupProblem } from './worktreeSetup';

it('takes files inside the repository and one line, and nothing that leads elsewhere', () => {
  expect(worktreeSetupProblem({ files: ['.env', 'apps/web/.env.local'], command: 'npm ci && npm run "build all"' })).toBeUndefined();
  for (const file of ['/etc/passwd', '../.env', 'apps/../../.env', '.git/config', 'apps/.GIT/config', 'C:\\env', '..\\env', '', 'a//b', './.env']) {
    expect(worktreeSetupProblem({ files: [file], command: '' }), file).toMatch(/is not a file in the repository/u);
  }
  expect(worktreeSetupProblem({ files: ['.env', '.env'], command: '' })).toBe('A file stands there twice.');
  expect(worktreeSetupProblem({ files: [], command: 'npm ci\nrm -r x' })).toBe('The command must be one line.');
});
