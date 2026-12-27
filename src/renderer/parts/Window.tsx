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
  /** The desktop window's chrome: macOS keeps room for its traffic lights. A browser tab has none. */
  windowChrome?: WindowChromePlatform;
  /** A dialog lies over it, so it takes no input. */
  inert: boolean;
  back: { shortcut?: string; disabled: boolean; onClick(): void };
  forward: { shortcut?: string; disabled: boolean; onClick(): void };
  /** Where a page puts what stands in the bar: its `TitleRow`, or the `ListBar` of a page with a list. */
  titlebarSlot?: Ref<HTMLDivElement>;
  /** Which computer shows, where there is more than one. It stands in the bar on every page. */
  computer?: ReactNode;
  newTask?: ReactNode;
  rail: ReactNode;
  /** At the foot of the rail. */
  railFoot?: ReactNode;
  children: ReactNode;
  overlays?: ReactNode;
}) {
  return (
    <div ref={props.rootRef} className="p-window app-shell" {...piece('app')} tabIndex={-1} data-window-chrome={props.windowChrome}>
      <div className="p-body" inert={props.inert ? true : undefined} aria-hidden={props.inert ? true : undefined}>
        <header className="p-titlebar p-low">
          {props.windowChrome === 'macos' ? <div className="p-titlebar__traffic-spacer" aria-hidden="true" /> : null}
          <div className="p-titlebar__nav">
            <IconButton icon="back" label="Back" {...(props.back.shortcut ? { shortcut: props.back.shortcut } : {})} disabled={props.back.disabled} onPress={props.back.onClick} />
            <IconButton icon="forward" label="Forward" {...(props.forward.shortcut ? { shortcut: props.forward.shortcut } : {})} disabled={props.forward.disabled} onPress={props.forward.onClick} />
          </div>
          {props.titlebarSlot ? <div ref={props.titlebarSlot} className="p-titlebar__slot" /> : <div className="p-titlebar__spacer" />}
          {props.computer}
          {props.newTask}
        </header>
        <div className="p-canvas__content">
          <nav id="app-navigation" aria-label="Primary" className="p-rail">
            {props.rail}
            {props.railFoot ? <div className="p-rail__foot">{props.railFoot}</div> : null}
          </nav>
          {props.children}
        </div>
      </div>
      {props.overlays}
    </div>
  );
}

/**
 * A page's title in the window's bar, where the page has no room for one, with its `menu`, a word about its `place` and its
 * `steps`. One that only `echoes` the title of the page stands there once that one is out of sight, and `moves` as it comes
 * while a person scrolls.
 */
export function TitleRow({ title, titleRef, field, onRename, echoes, shown = true, moves, menu, place, steps }: {
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  /** Stands in the place of the title while it is changed. */
  field?: ReactNode;
  /** A second press on the title changes it. */
  onRename?: (() => void) | undefined;
  echoes?: boolean;
  shown?: boolean;
  moves?: boolean;
  menu?: ReactNode;
  place?: ReactNode;
  steps?: ReactNode;
}) {
  return (
    <div className="p-titlerow" data-shown={shown || undefined} data-moves={moves || undefined} inert={shown ? undefined : true} aria-hidden={shown ? undefined : true}>
      {field ? <div className="p-titlerow__field">{field}</div>
        : echoes ? <span className="p-titlerow__name" aria-hidden="true" title={title} onDoubleClick={onRename}>{title}</span>
          : <h1 ref={titleRef} className="p-titlerow__name" tabIndex={titleRef ? -1 : undefined} title={title} onDoubleClick={onRename}>{title}</h1>}
      {menu}
      {place ? <span className="p-titlerow__place">{place}</span> : null}
      {steps}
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
  const drawing = <><Icon name={icon} size={18} />{dot ? <span className="p-rail__dot" aria-hidden="true" /> : null}</>;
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
