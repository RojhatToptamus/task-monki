import type { ExternalToolProbeResult } from '../../shared/contracts';

/** A fact on a setting's line, in its own words; `blocked` when it keeps work from starting. */
export interface SettingFact {
  text: string;
  blocked: boolean;
  /** The whole of what the check said, for the tooltip. */
  title?: string;
}

/**
 * What a tool's check found, as its fact (DESIGN.md 5): its version when it answers, "Not found"
 * where none was found, "Could not run" when one was found and did not answer. A tool tasks need
 * reads in blocked ink when it is not there; an optional one stays quiet.
 */
export function toolFact(status: ExternalToolProbeResult | undefined): SettingFact {
  if (!status) return { text: 'Not checked', blocked: false };
  if (status.status === 'ok') {
    return { text: toolVersion(status.version) ?? 'Found', blocked: false, ...(status.version ? { title: status.version } : {}) };
  }
  return {
    text: status.status === 'missing' ? 'Not found' : 'Could not run',
    blocked: status.required,
    ...(status.error ? { title: status.error } : {})
  };
}

/** The version in a tool's first line of output: "git version 2.50.1 (Apple Git-155)" is 2.50.1. */
export function toolVersion(output: string | null | undefined): string | undefined {
  return output?.match(/\d+(?:\.\d+)+/u)?.[0];
}
