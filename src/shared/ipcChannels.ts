/**
 * Channels of the sandboxed Electron preload bridge: what needs main itself, the native
 * pickers, the Design canvas, window chrome and software update, and the
 * hand-off of a port to This computer's host. Every host operation travels on that port.
 */
export const IPC_INVOKE_CHANNELS = [
  'appearance:read',
  'appearance:write',
  'attachment:clipboard:readImage',
  'connectionKeys:available',
  'connectionKeys:save',
  'design:canvas:approve-external',
  'design:canvas:cover',
  'design:canvas:hide',
  'design:canvas:picture',
  'design:canvas:refresh',
  'design:canvas:show',
  'gitHost:connect',
  'gitHost:disconnect',
  'gitHost:status',
  'gitHubStep:allow',
  'gitHubStep:begin',
  'gitHubStep:end',
  'host:connect',
  'host:restart',
  'host:revealData',
  'repository:chooseFolder',
  'servers:add',
  'servers:delete',
  'servers:disallowGitHub',
  'servers:forget',
  'servers:show',
  'servers:withGitHub',
  'softwareUpdate:check',
  'softwareUpdate:download',
  'softwareUpdate:get',
  'softwareUpdate:install',
] as const;

export type IpcInvokeChannel = (typeof IPC_INVOKE_CHANNELS)[number];

/** Main's own Design canvas events, which the renderer merges with its host's. */
export const IPC_DESIGN_CANVAS_EVENT_CHANNEL = 'design:canvas:event' as const;
export const IPC_SOFTWARE_UPDATE_CHANNEL = 'softwareUpdate:state' as const;
export const IPC_WINDOW_CHROME_CHANNEL = 'windowChrome:sync' as const;
/** This computer's host status, pushed as it changes (`HostStatus`). */
export const IPC_HOST_STATUS_CHANNEL = 'host:status' as const;
/** Asked once as a page loads: the servers that the person added, and the one that it shows (`shown`), if any. */
export const IPC_SERVERS_CHANNEL = 'servers:known' as const;
/** This computer's Git host links, each pushed as it changes (its provider, then its `GitHostLinkStatus`). */
export const IPC_GIT_HOST_STATUS_CHANNEL = 'gitHost:statusChanged' as const;
/** A renderer's port to This computer's host, posted to the trusted main frame after `host:connect`. */
export const IPC_HOST_PORT_CHANNEL = 'task-monki:host-port' as const;
