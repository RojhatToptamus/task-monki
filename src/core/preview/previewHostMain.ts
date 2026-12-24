import { servePreviewHost } from './PreviewHost';

/**
 * A preview host's process: its parent, Task Monki, drives it over Node's IPC channel. When the
 * channel closes, the host closes its runtime and ends.
 */
servePreviewHost(
  {
    send: (message) => process.send?.(message),
    on: (event: 'message' | 'exit', listener: (message?: unknown) => void) => event === 'message' ? process.on('message', listener) : process.on('disconnect', listener)
  },
  () => process.exit(0)
);
