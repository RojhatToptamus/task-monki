import { createHostClient } from '../hostClient';
import { createHttpHostTransport } from '../hostTransports';
import { hostStores } from './hostStore';
import { noHubAccount } from './hubAccounts';
import type { Platform } from './platform';

/**
 * Development (`npm run dev:renderer`): the development host over HTTP as This computer, with no
 * engine to wait for, no window, no canvas and no hub. Its folder picker is the host's own.
 */
export function createDevelopmentPlatform(win: Window = window): Platform {
  const transport = createHttpHostTransport('/api');
  const chooseRepositoryFolder = () => transport.chooseRepositoryFolder();
  const { host, views, preferences } = hostStores(
    createHostClient(transport, { chooseRepositoryFolder, readClipboardImage: async () => undefined }, { previewSecrets: false })
  );
  // The diagnostic handle on the development host, as the desktop has one on This computer's.
  win.taskMonkiHost = host.ops;
  return {
    // The seed's Designs show without their canvas.
    local: { host, designs: true },
    hub: noHubAccount(),
    native: { openExternal: (url) => void win.open(url, '_blank', 'noopener,noreferrer') },
    views,
    preferences
  };
}
