import { MoreHorizontal } from 'lucide-react';
import { ActionMenu } from './ActionMenu';

interface DesignMenuItem {
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  danger?: boolean;
  separated?: boolean;
  action(): void;
}

export function DesignProjectMenu({
  title,
  canOpenInFinder,
  canDuplicate,
  canArchive,
  canDelete,
  onOpenInFinder,
  onDuplicate,
  onRename,
  onArchive,
  onDelete,
  onOpenChange
}: {
  title: string;
  canOpenInFinder: boolean;
  canDuplicate: boolean;
  canArchive: boolean;
  canDelete: boolean;
  /** Absent where the Design has no folder on this computer. */
  onOpenInFinder?(): void;
  onDuplicate(): void;
  /** Absent where the person may not rename it. */
  onRename?(): void;
  onArchive(): void;
  /** Absent where its host deletes none for the page. */
  onDelete?(): void;
  onOpenChange(open: boolean): void;
}) {
  const items: DesignMenuItem[] = [
    ...(onOpenInFinder ? [{ label: 'Open in Finder', disabled: !canOpenInFinder, action: onOpenInFinder }] : []),
    { label: 'Duplicate current', disabled: !canDuplicate, action: onDuplicate },
    ...(onRename ? [{ label: 'Rename…', action: onRename }] : []),
    { label: 'Archive', disabled: !canArchive, action: onArchive },
    ...(onDelete ? [{ label: 'Delete…', disabled: !canDelete, danger: true, separated: true, action: onDelete }] : [])
  ];
  return <DesignMenu label={`Design options for ${title}`} onOpenChange={onOpenChange} items={items} />;
}

export function DesignReadyMenu({
  ordinal,
  isCurrent,
  canRestore,
  canDuplicate,
  onRestore,
  onDuplicate
}: {
  ordinal: number;
  isCurrent: boolean;
  canRestore: boolean;
  canDuplicate: boolean;
  onRestore(): void;
  onDuplicate(): void;
}) {
  return (
    <DesignMenu
      label={`Ready state ${ordinal} options`}
      compact
      items={[
        ...(canRestore ? [{
          label: 'Restore this version',
          disabled: isCurrent,
          disabledReason: isCurrent ? 'Already the current version.' : undefined,
          action: onRestore
        }] : []),
        {
          label: 'Duplicate from here',
          disabled: !canDuplicate,
          action: onDuplicate
        }
      ]}
    />
  );
}

function DesignMenu({ label, items, compact = false, onOpenChange }: {
  label: string; items: readonly DesignMenuItem[]; compact?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  return <ActionMenu className={compact ? 'tm-design-ready-menu' : 'tm-design-project-menu'} label={label}
    tooltip={compact ? 'Version options' : 'Design options'}
    onOpenChange={onOpenChange}
    trigger={<MoreHorizontal aria-hidden="true" size={16} />}
    items={items.map(({ action, ...item }) => ({ ...item, onSelect: action }))} />;
}
