import { expect, it } from 'vitest';
import { neverApproved } from './neverApproved';

it.each([
  'npm publish', 'pnpm -r publish --access public', 'npm run release', 'npm run release:patch', 'yarn build:release', 'cargo publish', 'npx semantic-release', 'wrangler deploy', 'gh release create v1.2.0',
  'git tag v1.2.0', 'git tag -a v1.2.0 -m "Next"', 'git -C ../shop tag -d v1', 'docker push acme/shop:1', '/usr/bin/docker image push acme/shop', 'twine upload dist/*',
  'git push', 'git push --force origin main', 'git -c push.default=current push -fu origin work', 'git push origin :old', "/bin/zsh -c 'git push --force'", 'npm test && git push', 'echo $(git push)', 'FOO=1 git push --tags',
  'git branch -D work', 'git branch --delete work', 'git update-ref -d refs/heads/work', 'gh pr merge 4 --squash', 'gh repo delete acme/shop --yes', 'gh api -X DELETE repos/acme/shop/git/refs/heads/work', 'gh api --method DELETE repos/acme/shop', 'glab mr merge 4'
])('covers what lets something out, deletes it or goes to the Git host: %s', (command) => expect(neverApproved(command)).toBe(true));

it.each([
  'npm run build', 'npm install', 'cargo build --release', 'git tag', 'git tag --list "v1.*"', 'git tag -l', 'git branch', 'git branch new-work', 'git commit -m "Add the export"', 'git status && git diff', 'cat docs/release-notes.md', 'rm -rf dist',
  'node scripts/check.mjs', 'docker build -t shop .', 'gh pr view 4', 'gh pr checks 4'
])('leaves other work to the person\'s earlier yes: %s', (command) => expect(neverApproved(command)).toBe(false));
