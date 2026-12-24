import fs from 'node:fs';
import path from 'node:path';

export interface DesktopCliPathInput {
  platform: NodeJS.Platform;
  /** The environment the app was given: its PATH, its HOME and LOCALAPPDATA. */
  environment: NodeJS.ProcessEnv;
}

/**
 * The PATH the desktop app and every program it runs use. An app the person opens from Finder or
 * the Dock is given launchd's minimal PATH, so the folders their CLIs usually live in are added
 * ahead of it: the user's own, then the system's common ones. The user's are those of the HOME
 * the app was given, which every program it runs sees too, never another home's: a launch given
 * its own HOME and PATH (a check's, a scratch profile's) reaches no other home's CLIs.
 */
export function buildDesktopCliPath(input: DesktopCliPathInput): string {
  const { environment } = input;
  const existingEntries = splitPath(environment.PATH);
  const commonEntries = commonCliDirectories(input.platform, environment.LOCALAPPDATA);
  const homeDir = environment.HOME?.trim();
  const userEntries = homeDir
    ? userCliDirectories(input.platform, homeDir)
    : [];

  return [...new Set([...userEntries, ...commonEntries, ...existingEntries])].join(
    path.delimiter
  );
}

function commonCliDirectories(
  platform: NodeJS.Platform,
  localAppData?: string
): string[] {
  if (platform === 'darwin') {
    return ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  }
  if (platform === 'linux') {
    return ['/usr/local/bin', '/usr/bin', '/bin'];
  }
  return [
    'C:\\Program Files\\Git\\cmd',
    'C:\\Program Files\\GitHub CLI',
    ...(localAppData ? [path.join(localAppData, 'Programs', 'Git', 'cmd')] : [])
  ];
}

function userCliDirectories(platform: NodeJS.Platform, homeDir: string): string[] {
  if (platform !== 'darwin') return [];

  return [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.opencode', 'bin'),
    ...nvmNodeBinDirectories(homeDir)
  ];
}

function nvmNodeBinDirectories(homeDir: string): string[] {
  const versionsRoot = path.join(homeDir, '.nvm', 'versions', 'node');
  try {
    return fs
      .readdirSync(versionsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^v\d+\.\d+\.\d+$/u.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareNodeVersionsDescending)
      .map((version) => path.join(versionsRoot, version, 'bin'));
  } catch {
    return [];
  }
}

function compareNodeVersionsDescending(left: string, right: string): number {
  const leftParts = left.slice(1).split('.').map(Number);
  const rightParts = right.slice(1).split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = rightParts[index]! - leftParts[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

function splitPath(value?: string): string[] {
  return (value ?? '').split(path.delimiter).filter(Boolean);
}
