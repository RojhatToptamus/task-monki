import { useId, type ReactNode, type Ref } from 'react';
import type { WindowChromePlatform } from '../../shared/shell';
import { Icon, type IconName } from './Icon';
import { IconButton } from './IconButton';
import { piece, unseen } from './piece';
import { Progress } from './progress';
import { Tooltip } from './Tooltip';

/**
 * The app's frame, the same on every platform: the corner with the window's own buttons, Back and Forward, the rail under it,
 * and the page beside both up to the edges of the window, with the app's own dialogs over all of it. It has no bar: what is
 * open says its name in the page (`Page`). What each place offers is its own; the frame is not.
 */
export function Window(props: {
  rootRef?: Ref<HTMLDivElement>;
  /** The desktop window's chrome: macOS keeps room for its traffic lights. A browser tab has none. */
  windowChrome?: WindowChromePlatform;
  /** A dialog lies over it, so it takes no input. */
  inert: boolean;
  back: { shortcut?: string; disabled: boolean; onClick(): void };
  forward: { shortcut?: string; disabled: boolean; onClick(): void };
  rail: ReactNode;
  /** At the foot of the rail. */
  railFoot?: ReactNode;
  children: ReactNode;
  overlays?: ReactNode;
}) {
  return (
    <div ref={props.rootRef} className="p-window app-shell" {...piece('app')} tabIndex={-1} data-window-chrome={props.windowChrome}>
      <div className="p-body" inert={props.inert ? true : undefined} aria-hidden={props.inert ? true : undefined}>
        <header className="p-corner">
          <IconButton icon="back" label="Back" {...(props.back.shortcut ? { shortcut: props.back.shortcut } : {})} disabled={props.back.disabled} onPress={props.back.onClick} />
          <IconButton icon="forward" label="Forward" {...(props.forward.shortcut ? { shortcut: props.forward.shortcut } : {})} disabled={props.forward.disabled} onPress={props.forward.onClick} />
        </header>
        <nav id="app-navigation" aria-label="Primary" className="p-rail">
          {props.rail}
          {props.railFoot ? <div className="p-rail__foot">{props.railFoot}</div> : null}
        </nav>
        {props.children}
      </div>
      {props.overlays}
    </div>
  );
}

/**
 * One place in the rail, as a sign. The rail never expands, so its name lives in its tooltip and for a screen reader.
 * `dot` marks something new and `failed` something that went wrong. With `progress` it is no place: it says how far
 * something is, from 0 to 100.
 */
export function RailItem({ icon, label, tooltip = label, note, current, dot, failed, progress, progressLabel, onPress }: {
  icon: IconName;
  label: string;
  tooltip?: string;
  /** What waits there, for a screen reader. */
  note?: string | undefined;
  current?: boolean;
  dot?: boolean;
  failed?: boolean;
  progress?: number;
  progressLabel?: string;
  onPress?(): void;
}) {
  const noteId = useId();
  const drawing = <><Icon name={icon} />{dot ? <span className="p-rail__dot" aria-hidden="true" /> : null}</>;
  return (
    <Tooltip label={tooltip} side="right">
      {progress === undefined ? (
        <button type="button" className="p-rail__item" data-failed={failed || undefined} onClick={onPress} aria-label={label} aria-current={current ? 'page' : undefined} aria-describedby={note ? noteId : undefined}>
          {drawing}
          {note ? <span id={noteId} {...unseen}>{note}</span> : null}
        </button>
      ) : (
        <div className="p-rail__item" tabIndex={0} aria-label={label}>
          {drawing}
          <Progress label={progressLabel ?? label} percent={progress} />
        </div>
      )}
    </Tooltip>
  );
}

/** A choice at the foot of the rail that counts for every page, such as the computer: a `Menu` with a sign, and under it what is chosen, which must always be read. */
export function RailChoice({ chosen, children }: { chosen: string; children: ReactNode }) {
  return <div className="p-rail__choice">{children}<span aria-hidden="true" title={chosen}>{chosen}</span></div>;
}
