import path from 'node:path';
import { resolveClientToolMcpServerPath } from '../core/agent/clientTools/ClientToolBridge';
import { resolveOwnedProcessLauncherPath } from '../core/process/ownedProcess';
import type { HostConfig } from './composeHost';
import { PREVIEW_HOST_MODULE } from '../core/preview/PreviewHost';

/**
 * The executables of a host that runs under Node.js from a checkout, as the development host
 * and the workflow harnesses do: this Node runs the launcher, the preview host with Previewhost's
 * supervisor, and the client-tool MCP server.
 */
export function nodeHostExecutables(appRoot: string, node = process.execPath): HostConfig['executables'] {
  const checkout = { isPackaged: false, resourcesPath: '', appPath: appRoot };
  return {
    launcher: { executable: node, module: resolveOwnedProcessLauncherPath(checkout) },
    previewHost: { executable: node, module: PREVIEW_HOST_MODULE, supervisor: path.join(path.dirname(require.resolve('previewhost')), 'supervisor.js') },
    clientToolMcp: { executable: node, server: resolveClientToolMcpServerPath(checkout) }
  };
}
