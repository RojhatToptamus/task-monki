import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeNodeExecutable } from '../../../testSupport/fakeExecutable';
import {
  ANTIGRAVITY_ACP_PROFILE,
  CLAUDE_AGENT_ACP_PROFILE,
  GROK_ACP_PROFILE,
  OPENCODE_ACP_PROFILE,
  type AcpRuntimeProfile
} from './AcpRuntimeProfiles';
import { AgentNotDownloadedError } from '../agentVersion';
import { TEST_ACP_PROFILE } from '../../../testSupport/acpRuntimeProfile';
import {
  AcpRuntimeResolutionError,
  resolveAcpRuntime
} from './AcpRuntimeResolver';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: process.platform === 'win32' ? 10 : 0,
        retryDelay: 100
      })
    )
  );
});

describe('ACP runtime resolution', () => {
  it('rejects an unrelated candidate and tries the next candidate', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const unrelatedCandidate = await writeNodeExecutable(
      path.join(directory, 'generic'),
      'grok-preview',
      [
        'if (process.argv.includes("--version")) { console.log("unrelated-agent 1.0.0"); process.exit(0); }',
        'console.log("Usage: agent do-something-else");'
      ].join('\n')
    );
    const grok = await writeNodeExecutable(
      path.join(directory, 'real'),
      'grok',
      [
        'if (process.argv.includes("--version")) { console.log("grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]"); process.exit(0); }',
        'if (process.argv.includes("--help") && process.argv.includes("stdio")) {',
        '  console.error("Run the agent over stdio\\n\\nUsage: grok agent stdio [OPTIONS]");',
        '  process.exit(0);',
        '}',
        'process.exit(2);'
      ].join('\n')
    );
    const profile = {
      ...GROK_ACP_PROFILE,
      executableCandidates: [unrelatedCandidate, grok]
    };

    const resolved = await resolveAcpRuntime(profile, { cwd: directory });

    expect(resolved.executable).toBe(grok);
    expect(resolved.diagnostics.probes).toEqual([
      expect.objectContaining({
        executable: unrelatedCandidate,
        compatible: false,
        detail: expect.stringContaining('launch contract failed')
      }),
      expect.objectContaining({ executable: grok, compatible: true })
    ]);
  });

  it.each(
    [
      {
        label: 'Test ACP Agent',
        profile: TEST_ACP_PROFILE,
        version: '0.50.0',
        help: 'Usage: test-acp [options] [command]\n      --acp  Starts the agent in ACP mode'
      },
      {
        label: 'Grok Build',
        profile: GROK_ACP_PROFILE,
        version: 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]',
        help: 'Run the agent over stdio\n\nUsage: grok agent stdio [OPTIONS]'
      },
      {
        label: 'Antigravity',
        profile: ANTIGRAVITY_ACP_PROFILE,
        version: '1.6.4',
        help: 'Usage: agy acp [flags]\n\nStart the Agent Client Protocol (ACP) stdio server\n\nFlags:\n  --cli_dir_name    Subdirectory under app_data_dir for CLI settings and logs'
      },
      {
        label: 'OpenCode',
        profile: OPENCODE_ACP_PROFILE,
        version: 'opencode v2.6.7',
        help: 'DESCRIPTION\n  Start an Agent Client Protocol server\n\nUSAGE\n  opencode acp [flags]\n\nFLAGS\n  --login    Run auth login instead of starting the server'
      },
      {
        label: 'Claude Agent ACP',
        profile: CLAUDE_AGENT_ACP_PROFILE,
        version: '0.59.0',
        help: 'Usage: claude [options] [command]\nClaude Code'
      }
    ] satisfies Array<{
      label: string;
      profile: AcpRuntimeProfile;
      version: string;
      help: string;
    }>
  )('accepts $label only after its exact launch contract responds', async ({
    profile,
    version,
    help
  }) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const executable = await writeNodeExecutable(
      directory,
      profile.descriptor.id,
      exactProbeScript(profile, version, help)
    );

    const resolved = await resolveAcpRuntime(profile, {
      cwd: directory,
      executable
    });

    expect(resolved).toMatchObject({ executable, version });
    expect(resolved.diagnostics.probes).toEqual([
      expect.objectContaining({
        explicit: true,
        compatible: true,
        version,
        detail: expect.stringContaining('ACP wire compatibility will be negotiated during initialize')
      })
    ]);
  });

  it('runs the downloaded Grok only where none on this computer is new enough, and never in place of a named one', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const grok = (folder: string, version: string) => writeNodeExecutable(path.join(directory, folder), 'grok', exactProbeScript(
      GROK_ACP_PROFILE, version, 'Run the agent over stdio\n\nUsage: grok agent stdio [OPTIONS]'
    ));
    const [old, own, downloaded] = await Promise.all([grok('old', 'grok 1.0.46 (5e9a58528b76) [stable]'), grok('own', 'grok 99.0.0'), grok('download', 'grok 99.0.0')]);
    const on = (executableCandidates: string[]) => ({ ...GROK_ACP_PROFILE, executableCandidates });
    const options = { cwd: directory, downloadedExecutable: () => downloaded };

    await expect(resolveAcpRuntime(on([old]), options)).resolves.toMatchObject({ executable: downloaded });
    await expect(resolveAcpRuntime(on([old, own]), options)).resolves.toMatchObject({ executable: own });
    await expect(resolveAcpRuntime(on([old]), { cwd: directory, downloadedExecutable: () => undefined })).rejects.toBeInstanceOf(AgentNotDownloadedError);
    await expect(resolveAcpRuntime(on([own]), { ...options, executable: old })).rejects.toMatchObject({
      code: 'RUNTIME_TOO_OLD',
      message: 'This Grok is older than Task Monki supports. Choose another executable in Settings › Agents.'
    });
  });

  it('refuses OpenCode 1 with the step that replaces it, on the PATH and named', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const version1 = await writeNodeExecutable(directory, 'opencode', exactProbeScript(
      OPENCODE_ACP_PROFILE, '1.18.34', 'opencode acp\n\nstart ACP (Agent Client Protocol) server\n\nOptions:\n  --cwd  working directory  [string]'
    ));
    const onPath = { ...OPENCODE_ACP_PROFILE, executableCandidates: [version1] };

    await expect(resolveAcpRuntime(onPath, { cwd: directory, downloadedExecutable: () => undefined })).rejects.toThrow(
      'Your OpenCode 1.18.34 is older than Task Monki supports. Download OpenCode in Settings › Agents.'
    );
    await expect(resolveAcpRuntime(OPENCODE_ACP_PROFILE, { cwd: directory, executable: version1 })).rejects.toThrow(
      'This OpenCode is older than Task Monki supports. Choose another executable in Settings › Agents.'
    );
  });

  it('rejects an explicitly configured executable when only its version probe succeeds', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const executable = await writeNodeExecutable(
      directory,
      'unrelated-agent',
      [
        'if (process.argv.includes("--version")) { console.log("unrelated-agent 1.0.0"); process.exit(0); }',
        'if (process.argv.includes("--help")) { console.log("Usage: unrelated-agent"); process.exit(0); }',
        'process.exit(2);'
      ].join('\n')
    );

    const error = await resolveAcpRuntime(TEST_ACP_PROFILE, {
      cwd: directory,
      executable
    }).then(
      () => undefined,
      (cause: unknown) => cause
    );

    expect(error).toBeInstanceOf(AcpRuntimeResolutionError);
    expect(error).toMatchObject({
      code: 'ACP_RUNTIME_INCOMPATIBLE',
      diagnostics: {
        selectedExecutable: executable,
        selectedVersion: 'unrelated-agent 1.0.0',
        probes: [
          expect.objectContaining({
            explicit: true,
            compatible: false,
            version: 'unrelated-agent 1.0.0',
            detail: expect.stringContaining('Test ACP launch contract failed')
          })
        ]
      }
    });
    expect((error as Error).message).toContain(
      'A version response alone does not prove the required ACP launch contract'
    );
  });

  it('reports an explicitly missing executable as not found', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const missingExecutable = path.join(directory, 'missing-test-acp');

    const error = await resolveAcpRuntime(TEST_ACP_PROFILE, {
      cwd: directory,
      executable: missingExecutable
    }).then(
      () => undefined,
      (cause: unknown) => cause
    );

    expect(error).toBeInstanceOf(AcpRuntimeResolutionError);
    expect(error).toMatchObject({
      code: 'ACP_RUNTIME_NOT_FOUND',
      diagnostics: {
        selectedExecutable: missingExecutable,
        probes: [expect.objectContaining({ compatible: false })]
      }
    });
  });

  it('uses a portable non-secret environment until the candidate proves provider identity', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const executable = await writeNodeExecutable(
      directory,
      'test-acp-environment-contract',
      [
        'if (process.env.PATH === undefined) process.exit(10);',
        'if (process.env.TEST_ACP_API_KEY !== undefined) process.exit(11);',
        'if (process.env.XDG_CONFIG_HOME !== undefined) process.exit(13);',
        'if (process.env.HTTPS_PROXY !== undefined) process.exit(14);',
        'if (process.env.CODEX_HOME !== undefined) process.exit(15);',
        'if (process.env.TASK_MONKI_UNRELATED_SECRET !== undefined) process.exit(16);',
        exactProbeScript(
          TEST_ACP_PROFILE,
          '0.50.0',
          'Usage: test-acp [options] [command]\\n      --acp  Starts the agent in ACP mode'
        )
      ].join('\n')
    );

    const resolved = await resolveAcpRuntime(TEST_ACP_PROFILE, {
      cwd: directory,
      executable,
      environment: {
        PATH: process.env.PATH,
        TEST_ACP_API_KEY: 'allowed-provider-secret',
        XDG_CONFIG_HOME: '/secret/provider-config',
        HTTPS_PROXY: 'https://user:proxy-secret@example.test',
        CODEX_HOME: '/secret/codex-home',
        TASK_MONKI_UNRELATED_SECRET: 'must-not-pass'
      }
    });

    expect(resolved.executable).toBe(executable);
  });

  it('redacts and bounds failed probe output before returning diagnostics', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const executable = await writeNodeExecutable(
      directory,
      'noisy-test-acp-candidate',
      [
        'if (process.argv.includes("--version")) {',
        '  console.error("candidate diagnostic TOPSECRET123 " + "x".repeat(16 * 1024));',
        '  process.exit(9);',
        '}',
        'process.exit(2);'
      ].join('\n')
    );

    const error = await resolveAcpRuntime(TEST_ACP_PROFILE, {
      cwd: directory,
      executable,
      environment: {
        PATH: process.env.PATH,
        TEST_ACP_API_KEY: 'TOPSECRET123'
      }
    }).then(
      () => undefined,
      (cause: unknown) => cause
    );

    expect(error).toBeInstanceOf(AcpRuntimeResolutionError);
    const detail = (error as AcpRuntimeResolutionError).diagnostics.probes[0]?.detail ?? '';
    expect(detail).toContain('Version probe failed');
    expect(detail).toContain('[REDACTED]');
    expect(detail).toContain('[diagnostic truncated]');
    expect(detail).not.toContain('TOPSECRET123');
    expect(Buffer.byteLength(detail, 'utf8')).toBeLessThanOrEqual(8 * 1024);
    expect((error as Error).message).not.toContain('TOPSECRET123');
  });

  it('redacts successful stdout before treating it as version diagnostics', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-resolver-'));
    temporaryDirectories.push(directory);
    const executable = await writeNodeExecutable(
      directory,
      'test-acp-version-redaction',
      exactProbeScript(
        TEST_ACP_PROFILE,
        'test-acp TOPSECRET123',
        'Usage: test-acp [options] [command]\n      --acp  Starts the agent in ACP mode'
      )
    );

    const resolved = await resolveAcpRuntime(TEST_ACP_PROFILE, {
      cwd: directory,
      executable,
      environment: {
        PATH: process.env.PATH,
        TEST_ACP_API_KEY: 'TOPSECRET123'
      }
    });

    expect(resolved.version).toBe('test-acp [REDACTED]');
    expect(JSON.stringify(resolved.diagnostics)).not.toContain('TOPSECRET123');
  });
});

function exactProbeScript(
  profile: AcpRuntimeProfile,
  version: string,
  help: string
): string {
  const versionArgv = JSON.stringify(profile.versionArgv);
  const contractArgv = JSON.stringify(profile.launchContractProbe.argv);
  return [
    'const argv = process.argv.slice(2);',
    `if (JSON.stringify(argv) === ${JSON.stringify(versionArgv)}) {`,
    `  console.log(${JSON.stringify(version)});`,
    '  process.exit(0);',
    '}',
    `if (JSON.stringify(argv) === ${JSON.stringify(contractArgv)}) {`,
    // Real provider CLIs vary between stdout and stderr for help. The resolver
    // must use both streams without treating stderr help as a failed proof.
    `  console.error(${JSON.stringify(help)});`,
    '  process.exit(0);',
    '}',
    'console.error(`Unexpected argv: ${JSON.stringify(argv)}`);',
    'process.exit(2);'
  ].join('\n');
}
