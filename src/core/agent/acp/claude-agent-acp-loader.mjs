// Starts a bundled `claude-agent-acp` on the app's own binary run as Node. The app runs
// it with ELECTRON_RUN_AS_NODE=1 and the adapter's entry as its first argument. It removes the
// variable before the adapter loads, so neither the Claude Code it starts, nor the agent's
// commands, nor a sign-in command sees it, and removes itself from the arguments, so the adapter
// reads its own flags and names its own entry when it asks to be run again.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

delete process.env.ELECTRON_RUN_AS_NODE;

const entry = process.argv[2];
if (!entry || !path.isAbsolute(entry)) {
  process.stderr.write('claude-agent-acp-loader: the adapter entry must be an absolute path.\n');
  process.exit(64);
}
process.argv.splice(1, 1);
await import(pathToFileURL(entry).href);
