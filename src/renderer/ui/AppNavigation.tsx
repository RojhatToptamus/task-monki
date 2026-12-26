import type { IconName } from '../parts/Icon';
import { RailItem as RailSign } from '../parts/Window';

/** The app's pages, as the rail names them, in its order. Settings stands at its foot. */
export const RAIL = {
  inbox: { label: 'Inbox', icon: 'inbox', waiting: 'inbox-waiting' },
  tasks: { label: 'Tasks', icon: 'tasks' },
  chats: { label: 'Chats', icon: 'chats' },
  designs: { label: 'Designs', icon: 'designs' },
  previews: { label: 'Previews', icon: 'previews' },
  settings: { label: 'Settings', icon: 'settings' }
} as const;

/** One of the app's pages in the rail. Where something waits on the person its sign says so (`waiting`), and how many is in the tooltip and on the page itself. */
export function RailItem({
  label,
  icon,
  waiting: waitingIcon = icon,
  count = 0,
  countNoun = 'task',
  active,
  onClick
}: {
  label: string;
  icon: IconName;
  /** The icon while something waits. */
  waiting?: IconName;
  /** Items waiting on the user. */
  count?: number;
  countNoun?: string;
  active: boolean;
  onClick(): void;
}) {
  const waits = count > 0;
  return <RailSign icon={waits ? waitingIcon : icon} label={label} current={active} onPress={onClick}
    {...(waits ? { tooltip: `${label}, ${count > 99 ? '99+' : count} waiting`, note: `${count} ${countNoun}${count === 1 ? '' : 's'} waiting` } : {})} />;
}
