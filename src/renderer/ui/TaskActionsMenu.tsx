import { useState } from 'react';
import type { OpenTargetRef } from '../../shared/contracts';
import { Menu, type MenuItem } from '../parts/Menu';
import { useNotify } from './NotifyContext';
import { useOpenTargetMenuItems } from './OpenTargetMenu';

interface TaskActionsMenuProps {
  taskId: string;
  title: string;
  archived: boolean;
  openTarget?: OpenTargetRef;
  /** This computer's Archive and Delete, and Reopen, which undoes Archive. */
  /** Changes its name where it stands. */
  onRename?: (() => void) | undefined;
  onArchive?(taskId: string): void;
  onReopen?(taskId: string): void;
  onRequestDelete?(taskId: string): void;
  /** The task's own steps before Archive and Delete: Change base…, and a runner task's, by the person's rights. */
  steps?: readonly MenuItem[];
  /** On the task page: opens the raw run, event and provider records. */
  onOpenDebug?(): void;
  align?: 'start' | 'end';
}

/** A task's "…" menu: where its files open, then Rename, Debug, its own steps, then Archive (Reopen once archived) and Delete. */
export function TaskActionsMenu({
  taskId,
  title,
  archived,
  openTarget,
  onRename,
  onArchive,
  onReopen,
  onRequestDelete,
  onOpenDebug,
  steps = [],
  align = 'end'
}: TaskActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const notify = useNotify();
  const openTargetItems = useOpenTargetMenuItems(openTarget, open, (message) => notify(message, 'error'));
  const items: MenuItem[] = [
    ...openTargetItems,
    ...[
      ...(onRename ? [{ id: 'rename', label: 'Rename', onSelect: onRename }] : []),
      ...(onOpenDebug ? [{ id: 'debug', label: 'Debug', onSelect: onOpenDebug }] : []),
      ...steps,
      ...(archived && onReopen ? [{ id: 'reopen', label: 'Reopen', onSelect: () => onReopen(taskId) }]
        : onArchive ? [{ id: 'archive', label: 'Archive', disabled: archived, onSelect: () => onArchive(taskId) }] : []),
      ...(onRequestDelete ? [{ id: 'delete', label: 'Delete…', danger: true, onSelect: () => onRequestDelete(taskId) }] : [])
    ].map((item, index) => ({ ...item, separated: index === 0 }))
  ];
  if (!items.length) return null;
  return (
    <Menu
      label={`Task options for ${title}`}
      tooltip="Task options"
      side="bottom"
      align={align}
      open={open}
      onOpenChange={setOpen}
      items={items}
    />
  );
}
