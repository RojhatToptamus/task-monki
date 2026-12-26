import type { ExternalToolInstall } from '../../shared/contracts';
import { CopyIconButton } from '../parts/IconButton';
import { ActionButton } from '../parts/Button';
import { type useAction } from '../parts/useAction';

/** The one step for a missing Git: the system's installer, or its maker's page with the command of this computer's package manager. Why the installer did not open, its list says under itself. */
export function GitInstall({ install, action, onInstall }: { install: ExternalToolInstall; action: ReturnType<typeof useAction>; onInstall(): Promise<void> }) {
  if (install.kind === 'SYSTEM_DIALOG') {
    return <ActionButton action={action} className="primary-button" label="Install Git" busyLabel="Opening…" onRun={onInstall} />;
  }
  return <>
    {install.command ? <>
      <code className="tm-settings__path">{install.command}</code>
      <CopyIconButton value={install.command} label="Copy command" size={13} className="tm-iconbtn" />
    </> : null}
    <a className="outline-button" href={install.url} target="_blank" rel="noopener noreferrer">Get Git</a>
  </>;
}
