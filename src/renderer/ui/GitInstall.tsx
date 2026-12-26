import type { ExternalToolInstall } from '../../shared/contracts';
import { Button } from '../parts/Button';
import { type useAction } from '../parts/useAction';
import { Code } from '../parts/Code';

/** The one step for a missing Git: the system's installer, or its maker's page with the command of this computer's package manager. Why the installer did not open, its list says under itself. */
export function GitInstall({ install, action, onInstall }: { install: ExternalToolInstall; action: ReturnType<typeof useAction>; onInstall(): Promise<void> }) {
  if (install.kind === 'SYSTEM_DIALOG') {
    return <Button look="main" state={action.state()} busy="Opening…" onPress={() => void action.run(onInstall)}>Install Git</Button>;
  }
  return <>
    {install.command ? <Code copies={install.command}>{install.command}</Code> : null}
    <Button href={install.url}>Get Git</Button>
  </>;
}
