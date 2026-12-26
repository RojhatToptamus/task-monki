import type { ReactNode, Ref } from 'react';
import type { WindowChromePlatform } from '../../shared/shell';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';
import { piece } from './piece';

/**
 * The app's frame, the same on every platform: the window's top bar with Back,
 * Forward, a task's title row and New task, the rail, and the page beside it, with the app's own
 * dialogs over all of it. What each place offers is its own; the frame is not.
 */
export function AppFrame(props: {
  rootRef?: Ref<HTMLDivElement>;
  inputModality?: string;
  /** The desktop window's chrome: macOS keeps room for its traffic lights. A browser tab has none. */
  windowChrome?: WindowChromePlatform;
  /** Behind an app dialog, the frame and the page take no input. */
  inert: boolean;
  /** Behind a task page's own dialog, the top bar and the rail take none. */
  chromeInert: boolean;
  railInert: boolean;
  back: { disabled: boolean; onClick(): void };
  forward: { disabled: boolean; onClick(): void };
  /** Before Back: where a page with a list puts what closes and opens it. */
  titlebarLead?: Ref<HTMLDivElement>;
  /** Where a page puts its title row (TaskDetail, a page with a list). */
  titlebarSlot?: Ref<HTMLDivElement>;
  newTask?: ReactNode;
  rail: ReactNode;
  children: ReactNode;
  overlays?: ReactNode;
}) {
  return (
    <div ref={props.rootRef} className="tm-app app-shell" {...piece('app')} tabIndex={-1} data-input-modality={props.inputModality}
      data-window-chrome={props.windowChrome}>
      <div className="tm-body" inert={props.inert ? true : undefined} aria-hidden={props.inert ? true : undefined}>
        <div className="tm-canvas">
          <div className="tm-canvas__workspace">
            <header className="tm-titlebar" data-window-chrome={props.windowChrome}
              inert={props.chromeInert ? true : undefined} aria-hidden={props.chromeInert ? true : undefined}>
              {props.windowChrome === 'macos' ? <div className="tm-titlebar__traffic-spacer" aria-hidden="true" /> : null}
              <div className="tm-titlebar__nav">
                {props.titlebarLead ? <div ref={props.titlebarLead} className="tm-titlebar__lead" /> : null}
                <Tooltip label="Back">
                  <button type="button" className="tm-iconbtn" onClick={props.back.onClick} disabled={props.back.disabled} aria-label="Back">
                    <Icon name="back" />
                  </button>
                </Tooltip>
                <Tooltip label="Forward">
                  <button type="button" className="tm-iconbtn" onClick={props.forward.onClick} disabled={props.forward.disabled} aria-label="Forward">
                    <Icon name="forward" />
                  </button>
                </Tooltip>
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
              </nav>
              {props.children}
            </div>
          </div>
        </div>
      </div>
      {props.overlays}
    </div>
  );
}
