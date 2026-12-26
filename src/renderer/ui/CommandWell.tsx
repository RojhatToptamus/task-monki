import { CopyIconButton } from '../parts/IconButton';

/** A command the person runs in a terminal of their own: its text in a well, with Copy at its end. */
export function CommandWell({ command }: { command: string }) {
  return (
    <div className="tm-command">
      <code>{command}</code>
      <CopyIconButton value={command} label="Copy command" size={13} />
    </div>
  );
}
