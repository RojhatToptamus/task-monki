import { useId } from 'react';
import { Tooltip } from '../parts/Tooltip';
import { Icon, type IconName } from '../parts/Icon';
import { unseen } from '../parts/piece';

/** The app's pages, as the rail names them, in its order. Settings stands at its foot. */
export const RAIL = {
  inbox: { label: 'Inbox', icon: 'inbox', waiting: 'inbox-waiting' },
  tasks: { label: 'Tasks', icon: 'tasks' },
  chats: { label: 'Chats', icon: 'chats' },
  designs: { label: 'Designs', icon: 'designs' },
  previews: { label: 'Previews', icon: 'previews' },
  settings: { label: 'Settings', icon: 'settings' }
} as const;

/**
 * One destination on the icon rail. The rail never expands, so the name lives
 * in the accessible label and in a tooltip. Where something waits on the user, the
 * icon says so (`waiting`); how many is in the tooltip and on the page itself.
 */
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
  const descriptionId = useId();
  const waiting = count > 0 ? `${count} ${countNoun}${count === 1 ? '' : 's'} waiting` : undefined;
  return (
    <Tooltip label={waiting ? `${label}, ${count > 99 ? '99+' : count} waiting` : label} side="right">
      <button
        type="button"
        className={`tm-rail__item${active ? ' tm-rail__item--active' : ''}`}
        onClick={onClick}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        aria-describedby={waiting ? descriptionId : undefined}
      >
        <Icon name={waiting ? waitingIcon : icon} size={18} />
        {waiting ? <span id={descriptionId} {...unseen}>{waiting}</span> : null}
      </button>
    </Tooltip>
  );
}
