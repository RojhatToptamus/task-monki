import { Icon, type IconName } from '../parts/Icon';

const PULL_REQUEST_ICONS = {
  draft: 'pull-request-draft',
  open: 'pull-request',
  merged: 'merged',
  closed: 'pull-request-closed'
} as const satisfies Record<string, IconName>;

export const pullRequestIcon = (state: keyof typeof PULL_REQUEST_ICONS): IconName => PULL_REQUEST_ICONS[state];

/** The icon carries a pull request's state, its number names it. */
export function PullRequestStateIcon({ state }: { state: keyof typeof PULL_REQUEST_ICONS }) {
  return <Icon name={PULL_REQUEST_ICONS[state]} size={13} label={state} />;
}
