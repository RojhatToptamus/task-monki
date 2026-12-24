import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { CLAUDE_AGENT_ACP_PROFILE } from '../core/agent/acp/AcpRuntimeProfiles';
import { resolveAcpRuntime } from '../core/agent/acp/AcpRuntimeResolver';
import {
  CodexRuntimeResolutionError,
  resolveCodexRuntime
} from '../core/agent/codex/CodexRuntimeResolver';
import {
  OpenCodeRuntimeResolutionError,
  resolveOpenCodeRuntime
} from '../core/agent/opencode/OpenCodeRuntimeResolver';
import { execFileOwnedPortable } from '../core/process/ownedProcess';
import { writeNodeExecutable, writeOutputExecutable } from './fakeExecutable';
import {
  failOnDefaultCodexDiscovery,
  isolatedHomeAt,
  providerFreePath
} from './providerCliIsolation';

describe('provider CLI isolation', () => {
  it('keeps the runtime resolvers from running a provider CLI on the machine PATH', async () => {
    const machine = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-machine-path-'));
    try {
      const bin = path.join(machine, 'bin');
      const runs = path.join(machine, 'provider-runs.log');
      for (const name of ['codex', 'claude-agent-acp', 'opencode']) {
        await writeNodeExecutable(
          bin,
          name,
          `require('node:fs').appendFileSync(${JSON.stringify(runs)}, ${JSON.stringify(`${name}\n`)});`
        );
      }
      await writeOutputExecutable(bin, 'machine-tool', 'machine tool');
      const environment = { PATH: providerFreePath(bin, path.join(machine, 'shadow')) };

      await expect(
        resolveCodexRuntime({
          cwd: machine,
          environment,
          appBundleCandidates: [],
          extensionRoots: []
        })
      ).rejects.toMatchObject({ name: 'CodexRuntimeResolutionError', diagnostics: [] });
      await expect(
        resolveAcpRuntime(CLAUDE_AGENT_ACP_PROFILE, { cwd: machine, environment })
      ).rejects.toMatchObject({ code: 'ACP_RUNTIME_NOT_FOUND' });
      await expect(
        resolveOpenCodeRuntime({ cwd: machine, environment })
      ).rejects.toBeInstanceOf(OpenCodeRuntimeResolutionError);
      expect(existsSync(runs)).toBe(false);
      if (process.platform !== 'win32') {
        await expect(
          execFileOwnedPortable('machine-tool', [], { cwd: machine, env: environment })
        ).resolves.toMatchObject({ stdout: 'machine tool\n' });
      }
    } finally {
      // Windows can still hold a handle in a directory of just-written executables.
      await fs.rm(machine, {
        recursive: true,
        force: true,
        maxRetries: process.platform === 'win32' ? 10 : 0,
        retryDelay: 100
      });
    }
  });

  it('gives every test the provider-free PATH without provider executable overrides', () => {
    expect(process.env.PATH).toBe(inject('providerFreePath'));
    for (const key of inject('providerExecutableEnvironmentKeys')) {
      expect(process.env[key]).toBeUndefined();
    }
  });

  it.skipIf(process.platform === 'win32')(
    'fails a test that leaves Codex discovery at its machine defaults',
    async () => {
      const home = isolatedHomeAt(os.homedir());
      expect(home).toBeDefined();

      await expect(
        resolveCodexRuntime({ cwd: home!.directory, appBundleCandidates: [] })
      ).rejects.toBeInstanceOf(CodexRuntimeResolutionError);
      expect(() => failOnDefaultCodexDiscovery(home!)).toThrow('machine defaults');
    }
  );
});
