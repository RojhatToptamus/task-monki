import type { NativeShell } from './nativeServices';

/** Everything of the desktop app that reaches the operating system's screen outside its window. */
export interface DesktopSurfaces extends NativeShell {
  /** The folder a person chose, or undefined when they canceled. */
  chooseFolder(title: string): Promise<string | undefined>;
  showError(title: string, content: string): void;
}

export interface ElectronSurfaces {
  shell: NativeShell;
  chooseFolder(title: string): Promise<string | undefined>;
  showErrorBox(title: string, content: string): void;
}

/**
 * The desktop's native surfaces. In a client check (`record` set), none of them reaches the screen
 * of the person at the machine: each is written to the check's log instead, a folder choice
 * answers as canceled and an error goes to the app's own output. A link keeps its line as just
 * the address, which the checks read.
 */
export function desktopSurfaces(electron: ElectronSurfaces, record?: (line: string) => Promise<void>): DesktopSurfaces {
  if (!record) {
    return {
      openPath: (target) => electron.shell.openPath(target),
      showItemInFolder: (target) => electron.shell.showItemInFolder(target),
      openExternal: (url) => electron.shell.openExternal(url),
      chooseFolder: (title) => electron.chooseFolder(title),
      showError: (title, content) => electron.showErrorBox(title, content)
    };
  }
  const log = (line: string) => record(line).catch((error: unknown) => console.error('Task Monki could not record a native action.', error));
  return {
    openPath: async (target) => {
      await log(`open-path ${target}`);
      return '';
    },
    showItemInFolder: (target) => void log(`reveal ${target}`),
    openExternal: (url) => log(url),
    chooseFolder: async (title) => {
      await log(`choose-folder ${title}`);
      return undefined;
    },
    showError: (title, content) => {
      console.error(`${title}: ${content}`);
      void log(`error ${title}`);
    }
  };
}
