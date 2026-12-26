import { IconButton } from '../parts/IconButton';

/** A command the person runs in a terminal of their own: its text in a well, with Copy at its end. */
export function CommandWell({ command }: { command: string }) {
  return (
    <div className="tm-command">
      <code>{command}</code>
      <IconButton copies={command} label="Copy command" />
    </div>
  );
}
