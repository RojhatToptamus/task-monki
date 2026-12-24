import fs from 'node:fs';
import path from 'node:path';
import { resolveClaudeAgentAcpLoaderPath } from '../../core/agent/acp/AcpConnectionLaunch';

/** Where `scripts/prepare-provider-runtimes.mjs` lays out the runtimes, and the app's resources hold them. */
const PROVIDER_RUNTIMES = 'provider-runtimes';
const ADAPTER_ENTRY = ['node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'];

/** Codex's own name for each macOS architecture, under its platform package's `vendor` (`@openai/codex` 0.141.0). */
const CODEX_TARGETS: Partial<Record<NodeJS.Architecture, string>> = {
  arm64: 'aarch64-apple-darwin',
  x64: 'x86_64-apple-darwin'
};

/**
 * The provider runtimes the app ships: Codex 0.141.0, and `claude-agent-acp` 0.109.0 with its Claude Code
 * binary, run on the app's own Electron as Node through the loader that removes `ELECTRON_RUN_AS_NODE`. Each
 * comes after a path named in Settings › Agents and after `TASK_MONKI_*_BIN`, so this says only where the
 * bundled one is.
 *
 * A packaged app (`resourcesPath`) reads them from its resources, as the prepare script lays them out under
 * `provider-runtimes`: `codex/bin/codex` beside its `codex-path`, and `claude-agent-acp/` with the adapter's
 * own `node_modules`, outside the asar archive; the loader sits beside the app's other launcher scripts
 * (`resolveClaudeAgentAcpLoaderPath`). Development reads them from the pinned development dependencies in
 * `appRoot`'s `node_modules`, and the loader from the source tree. Only what exists is returned; the bundles
 * are for macOS alone.
 */
export function bundledProviderExecutables(input: { resourcesPath?: string; appRoot: string }): {
  codex?: string;
  claudeAgentAcp?: { loader: string; adapterEntry: string };
} {
  const packaged = input.resourcesPath ? path.join(input.resourcesPath, PROVIDER_RUNTIMES) : undefined;
  const codex = packaged ? path.join(packaged, 'codex', 'bin', 'codex') : developmentCodex(input.appRoot);
  const adapterEntry = packaged
    ? path.join(packaged, 'claude-agent-acp', ...ADAPTER_ENTRY)
    : path.join(input.appRoot, ...ADAPTER_ENTRY);
  // One answer to where the loader is: the ACP adapter's own.
  const loader = resolveClaudeAgentAcpLoaderPath({
    isPackaged: Boolean(input.resourcesPath),
    resourcesPath: input.resourcesPath ?? '',
    appPath: input.appRoot
  });
  return {
    ...(codex && fs.existsSync(codex) ? { codex } : {}),
    ...(fs.existsSync(adapterEntry) && fs.existsSync(loader) ? { claudeAgentAcp: { loader, adapterEntry } } : {})
  };
}

/** The Codex binary of the platform package npm installed for this Mac's architecture. */
function developmentCodex(appRoot: string): string | undefined {
  const target = process.platform === 'darwin' ? CODEX_TARGETS[process.arch] : undefined;
  return target
    ? path.join(appRoot, 'node_modules', '@openai', `codex-darwin-${process.arch}`, 'vendor', target, 'bin', 'codex')
    : undefined;
}
