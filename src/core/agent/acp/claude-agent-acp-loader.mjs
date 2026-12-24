// Starts the bundled `claude-agent-acp` on the app's own binary run as Node. The app runs
// it with ELECTRON_RUN_AS_NODE=1, the adapter's entry and the downloaded Agent SDK's entry, which
// is where the adapter's one import of a package leads. It removes the
// variable before the adapter loads, so neither the Claude Code it starts, nor the agent's
// commands, nor a sign-in command sees it, and removes itself from the arguments, so the adapter
// reads its own flags and names its own entry when it asks to be run again.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

delete process.env.ELECTRON_RUN_AS_NODE;

const [entry, sdk] = process.argv.splice(2, 2);
if (![entry, sdk].every((file) => file && path.isAbsolute(file))) {
  process.stderr.write('claude-agent-acp-loader: the adapter and the Agent SDK must be absolute paths.\n');
  process.exit(64);
}
process.argv[1] = entry;
const url = pathToFileURL(sdk).href;
registerHooks({
  resolve: (specifier, context, next) => specifier === '@anthropic-ai/claude-agent-sdk' ? { url, shortCircuit: true } : next(specifier, context)
});
await import(pathToFileURL(entry).href);
