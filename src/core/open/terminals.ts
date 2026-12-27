import path from 'node:path';
import type { OpenTargetTerminalId } from '../../shared/contracts';

/** A terminal that Task Monki can open in a folder. */
export interface TerminalApp {
  id: OpenTargetTerminalId;
  label: string;
  /** Its names on the PATH. */
  commandNames: readonly string[];
  /** Where it is installed otherwise. */
  locations(home: string, env: NodeJS.ProcessEnv): string[];
  /**
   * What starts it in `directory`, which is also the folder that the program starts in. The folder stands as an argument
   * of its own, so a space, a quote or a semicolon in it means nothing.
   */
  launch(executable: string, directory: string): { executable: string; argv: string[] };
}

/** A Mac app opens a folder as Finder gives it one, by the path of the app, so another app of its name is never meant. */
function macApp(id: OpenTargetTerminalId, label: string, bundles: (home: string) => string[]): TerminalApp {
  return {
    id, label, commandNames: [], locations: bundles,
    launch: (bundle, directory) => ({ executable: 'open', argv: ['-a', bundle, directory] })
  };
}

const inApplications = (bundle: string) => (home: string) => [path.posix.join('/Applications', bundle), path.posix.join(home, 'Applications', bundle)];

function linuxApp(id: OpenTargetTerminalId, label: string, commandNames: readonly string[], argv: (directory: string) => string[]): TerminalApp {
  return { id, label, commandNames, locations: () => [], launch: (executable, directory) => ({ executable, argv: argv(directory) }) };
}

const MAC: readonly TerminalApp[] = [
  macApp('terminal', 'Terminal', () => ['/System/Applications/Utilities/Terminal.app']),
  macApp('iterm', 'iTerm', inApplications('iTerm.app')),
  macApp('ghostty', 'Ghostty', inApplications('Ghostty.app')),
  macApp('warp', 'Warp', inApplications('Warp.app'))
];

const WINDOWS: readonly TerminalApp[] = [{
  id: 'windows-terminal', label: 'Windows Terminal', commandNames: ['wt'],
  locations: (_home, env) => (env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe')] : []),
  // It reads a semicolon in its arguments as the end of a command, so it gets the folder that it starts in.
  launch: (executable) => ({ executable, argv: ['-d', '.'] })
}];

const LINUX: readonly TerminalApp[] = [
  linuxApp('gnome-terminal', 'GNOME Terminal', ['gnome-terminal'], (directory) => [`--working-directory=${directory}`]),
  linuxApp('ptyxis', 'Ptyxis', ['ptyxis'], (directory) => ['--new-window', `--working-directory=${directory}`]),
  linuxApp('konsole', 'Konsole', ['konsole'], (directory) => ['--workdir', directory]),
  linuxApp('xfce-terminal', 'Xfce Terminal', ['xfce4-terminal'], (directory) => [`--working-directory=${directory}`]),
  linuxApp('ghostty', 'Ghostty', ['ghostty'], (directory) => [`--working-directory=${directory}`]),
  linuxApp('kitty', 'kitty', ['kitty'], (directory) => ['--directory', directory]),
  linuxApp('alacritty', 'Alacritty', ['alacritty'], (directory) => ['--working-directory', directory]),
  linuxApp('wezterm', 'WezTerm', ['wezterm'], (directory) => ['start', '--cwd', directory]),
  // Which one it is, only the system knows, so it gets no argument of its own.
  linuxApp('default-terminal', 'Terminal', ['x-terminal-emulator'], () => [])
];

export function terminalsOf(platform: NodeJS.Platform): readonly TerminalApp[] {
  return platform === 'darwin' ? MAC : platform === 'win32' ? WINDOWS : platform === 'linux' ? LINUX : [];
}
