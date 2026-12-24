import { describe, expect, it } from 'vitest';
import type { ExternalToolProbeResult } from '../../shared/contracts';
import { toolFact } from './toolFacts';

describe('toolFact', () => {
  it('says a tool by its version, or by whether one was found, in blocked ink only where tasks need it', () => {
    expect(toolFact(probe({ status: 'ok', version: 'git version 2.50.1 (Apple Git-155)' })))
      .toEqual({ text: '2.50.1', blocked: false, title: 'git version 2.50.1 (Apple Git-155)' });
    expect(toolFact(probe({ status: 'missing', error: 'git was not found.' })))
      .toEqual({ text: 'Not found', blocked: true, title: 'git was not found.' });
    expect(toolFact(probe({ status: 'error', error: 'Command failed: git --version' })))
      .toMatchObject({ text: 'Could not run', blocked: true });
    expect(toolFact(undefined)).toEqual({ text: 'Not checked', blocked: false });
  });
});

function probe(overrides: Partial<ExternalToolProbeResult>): ExternalToolProbeResult {
  return {
    tool: 'git',
    label: 'Git',
    required: true,
    source: 'auto',
    configuredPath: null,
    executable: 'git',
    resolvedPath: overrides.status === 'missing' ? null : '/usr/bin/git',
    status: 'ok',
    version: null,
    error: null,
    ...overrides
  };
}
