import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { ACP_RUNTIME_PROFILES } from '../core/agent/acp/AcpRuntimeProfiles';
import { TASK_MONKI_CODEX_BIN_ENV } from '../core/agent/codex/CodexRuntimeResolver';
import { TASK_MONKI_OPENCODE_BIN_ENV } from '../core/agent/opencode/OpenCodeRuntimeResolver';
import { providerFreePath } from './providerCliIsolation';

// Built once per run: linking the other entries of a large PATH directory is
// too slow to repeat for every test file.
export default function setup(project: TestProject): () => void {
  const shadowRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-monki-provider-free-path-'));
  project.provide('providerFreePath', providerFreePath(process.env.PATH ?? '', shadowRoot));
  project.provide('providerExecutableEnvironmentKeys', [
    TASK_MONKI_CODEX_BIN_ENV,
    TASK_MONKI_OPENCODE_BIN_ENV,
    ...ACP_RUNTIME_PROFILES.map((profile) => profile.executableEnvironmentKey)
  ]);
  return () => fs.rmSync(shadowRoot, { recursive: true, force: true });
}
