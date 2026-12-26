import { useId, type ReactNode, type Ref } from 'react';
import type { WindowChromePlatform } from '../../shared/shell';
import { Icon, type IconName } from './Icon';
import { IconButton } from './IconButton';
import { piece, unseen } from './piece';
import { Progress } from './progress';
import { Tooltip } from './Tooltip';

/**
 * The app's frame, the same on every platform: the window's top bar with Back,
 * Forward, a task's title row and New task, the rail, and the page beside it, with the app's own
 * dialogs over all of it. What each place offers is its own; the frame is not.
 */
export function Window(props: {
  rootRef?: Ref<HTMLDivElement>;
  inputModality?: string;
  /** The desktop window's chrome: macOS keeps room for its traffic lights. A browser tab has none. */
  windowChrome?: WindowChromePlatform;
  /** Behind an app dialog, the frame and the page take no input. */
  inert: boolean;
  /** Behind a task page's own dialog, the top bar and the rail take none. */
  chromeInert: boolean;
  railInert: boolean;
  back: { shortcut?: string; disabled: boolean; onClick(): void };
  forward: { shortcut?: string; disabled: boolean; onClick(): void };
  /** Where a page puts its title row (TaskDetail, a page with a list). */
  titlebarSlot?: Ref<HTMLDivElement>;
  newTask?: ReactNode;
  rail: ReactNode;
  /** At the foot of the rail. */
  railFoot?: ReactNode;
  children: ReactNode;
  overlays?: ReactNode;
}) {
  return (
    <div ref={props.rootRef} className="tm-app app-shell" {...piece('app')} tabIndex={-1} data-input-modality={props.inputModality}
      data-window-chrome={props.windowChrome}>
      <div className="tm-body" inert={props.inert ? true : undefined} aria-hidden={props.inert ? true : undefined}>
        <header className="tm-titlebar p-low" inert={props.chromeInert ? true : undefined} aria-hidden={props.chromeInert ? true : undefined}>
          {props.windowChrome === 'macos' ? <div className="tm-titlebar__traffic-spacer" aria-hidden="true" /> : null}
          <div className="tm-titlebar__nav">
            <IconButton icon="back" label="Back" {...(props.back.shortcut ? { shortcut: props.back.shortcut } : {})} disabled={props.back.disabled} onPress={props.back.onClick} />
            <IconButton icon="forward" label="Forward" {...(props.forward.shortcut ? { shortcut: props.forward.shortcut } : {})} disabled={props.forward.disabled} onPress={props.forward.onClick} />
          </div>
          {/* The task page renders its title row here (TaskDetail). */}
          {props.titlebarSlot ? <div ref={props.titlebarSlot} className="tm-titlebar__slot" /> : null}
          <div className="tm-titlebar__spacer" />
          {props.newTask}
        </header>
        <div className="tm-canvas__content">
          <nav id="app-navigation" aria-label="Primary" className="tm-rail"
            inert={props.railInert ? true : undefined} aria-hidden={props.railInert ? true : undefined}>
            {props.rail}
            {props.railFoot ? <div className="tm-rail__foot">{props.railFoot}</div> : null}
          </nav>
          {props.children}
        </div>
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
  const drawing = <><Icon name={icon} size={18} />{dot ? <span className="tm-rail__dot" aria-hidden="true" /> : null}</>;
  return (
    <Tooltip label={tooltip} side="right">
      {progress === undefined ? (
        <button type="button" className="tm-rail__item" data-failed={failed || undefined} onClick={onPress} aria-label={label} aria-current={current ? 'page' : undefined} aria-describedby={note ? noteId : undefined}>
          {drawing}
          {note ? <span id={noteId} {...unseen}>{note}</span> : null}
        </button>
      ) : (
        <div className="tm-rail__item" tabIndex={0} aria-label={label}>
          {drawing}
          <Progress label={progressLabel ?? label} percent={progress} />
        </div>
      )}
    </Tooltip>
  );
}
