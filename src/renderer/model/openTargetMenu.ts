import type {
  OpenTargetAction,
  OpenTargetAppId,
  OpenTargetInspection
} from '../../shared/contracts';

export interface OpenTargetMenuItem {
  id: string;
  label: string;
  action: OpenTargetAction;
  appId?: OpenTargetAppId;
  /** A short muted value on the item's line: the app Open uses, or Default in Open with. */
  meta?: string;
  /** Another kind of app begins with it. */
  separated?: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export interface OpenTargetMenuModel {
  /** Open, in the preferred app (named beside it) or the system's default app. */
  primary: OpenTargetMenuItem;
  /** Every app that can open the target: the preferred one, the other editors, then the other terminals. */
  openWith: OpenTargetMenuItem[];
  utilities: OpenTargetMenuItem[];
}

/**
 * Finder's grammar: Open uses the preferred app; Open with lists the editors, then the terminals. The app that was used
 * last (`used`, the newest first) is the preferred one and leads the list, whichever of the two it is.
 */
export function buildOpenTargetMenuModel(
  inspection: OpenTargetInspection,
  used: readonly OpenTargetAppId[] = []
): OpenTargetMenuModel {
  const inFolder = inspection.target.type === 'repository' || inspection.target.type === 'worktree';
  const editors = inspection.apps.filter((app) => app.id !== 'default').map((app) => ({ app, action: 'open' as const }));
  const terminals = inFolder ? inspection.terminals.map((app) => ({ app, action: 'openTerminal' as const })) : [];
  const offered = [...editors, ...terminals];
  const byId = (id: OpenTargetAppId) => offered.find(({ app }) => app.id === id);
  const preferred = used.map(byId).find(Boolean) ?? byId(inspection.preferredAppId);
  const openState = { disabled: !inspection.canOpen, disabledReason: inspection.disabledReason };
  const primary: OpenTargetMenuItem = {
    id: 'open',
    label: 'Open',
    meta: preferred?.app.label,
    action: preferred?.action ?? 'open',
    appId: preferred?.app.id ?? 'default',
    ...openState
  };

  const rest = offered.filter((candidate) => candidate !== preferred);
  const openWith: OpenTargetMenuItem[] = [...(preferred ? [preferred] : []), ...rest].map(({ app, action }) => ({
    id: `openWith:${app.id}`,
    label: app.label,
    meta: app === preferred?.app ? 'Default' : undefined,
    action,
    appId: app.id,
    // A line parts the terminals from the editors.
    ...(action === 'openTerminal' && app !== preferred?.app && rest.find((candidate) => candidate.action === 'openTerminal')?.app === app ? { separated: true } : {}),
    ...openState
  }));

  const utilities: OpenTargetMenuItem[] = [
    {
      id: 'copyPath',
      label: 'Copy path',
      action: 'copyPath'
    }
  ];

  if (inspection.target.type === 'worktreeFile' && inspection.target.kind !== 'directory') {
    utilities.push({
      id: 'copyFileContents',
      label: 'Copy file contents',
      action: 'copyFileContents',
      disabled: !inspection.canCopyFileContents,
      disabledReason: inspection.copyFileContentsDisabledReason
    });
  }

  utilities.push(
    {
      id: 'reveal',
      label: inspection.revealLabel,
      action: 'reveal',
      disabled: !inspection.canReveal,
      disabledReason: inspection.canReveal ? undefined : 'No existing parent folder.'
    }
  );

  return { primary, openWith, utilities };
}
