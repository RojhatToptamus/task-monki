import { useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import type { OpenTargetRef } from '../../shared/contracts';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { useNotify } from './NotifyContext';
import { useOpenTargetMenuItems } from './OpenTargetMenu';

interface TaskActionsMenuProps {
  taskId: string;
  title: string;
  archived: boolean;
  openTarget?: OpenTargetRef;
  /** This computer's Archive and Delete, and Reopen, which undoes Archive. */
  onArchive?(taskId: string): void;
  onReopen?(taskId: string): void;
  onRequestDelete?(taskId: string): void;
  /** The task's own steps before Archive and Delete: Change base…, and a runner task's, by the person's rights. */
  steps?: readonly ActionMenuItem[];
  /** On the task page: opens the raw run, event and provider records. */
  onOpenDebug?(): void;
  className?: string;
  align?: 'start' | 'end';
}

/** A task's "…" menu: where its files open, then Debug, its own steps, then Archive (Reopen once archived) and Delete. */
export function TaskActionsMenu({
  taskId,
  title,
  archived,
  openTarget,
  onArchive,
  onReopen,
  onRequestDelete,
  onOpenDebug,
  steps = [],
  className = '',
  align = 'end'
}: TaskActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const notify = useNotify();
  const openTargetItems = useOpenTargetMenuItems(openTarget, open, (message) => notify(message, 'error'));
  const items: ActionMenuItem[] = [
    ...openTargetItems,
    ...(onOpenDebug ? [{ id: 'debug', label: 'Debug', separated: true, onSelect: onOpenDebug }] : []),
    ...steps,
    ...(archived && onReopen ? [{ id: 'reopen', label: 'Reopen', separated: true, onSelect: () => onReopen(taskId) }]
      : onArchive ? [{ id: 'archive', label: 'Archive', separated: true, disabled: archived, onSelect: () => onArchive(taskId) }] : []),
    ...(onRequestDelete ? [{ id: 'delete', label: 'Delete…', danger: true, separated: true, onSelect: () => onRequestDelete(taskId) }] : [])
  ];
  if (!items.length) return null;
  return (
    <ActionMenu
      className={`tm-taskmenu ${className}`.trim()}
      label={`Task options for ${title}`}
      tooltip="Task options"
      side="bottom"
      align={align}
      open={open}
      onOpenChange={setOpen}
      trigger={<MoreHorizontal aria-hidden="true" size={16} />}
      items={items}
    />
  );
}
