import type { ReactNode } from 'react';
import type { Tone } from '../model/viewTypes';
import { Disclosure } from '../parts/Disclosure';
import { StateWord } from '../parts/State';

export interface FindingRowProps {
  tone: Tone;
  /** Severity word (e.g. "Blocker"), in its tone beside the title. */
  severityLabel: string;
  title: string;
  /** Mono file:line (or other value) reference. */
  reference: string;
  /** Expanded body — explanation, recommendation, etc. */
  detail?: ReactNode;
  /** Whether the disclosure starts open. */
  open?: boolean;
}

/**
 * One finding, rendered identically everywhere: a severity label, the title and
 * a mono reference, and a disclosure for the detail.
 */
export function FindingRow({ tone, severityLabel, title, reference, detail, open = false }: FindingRowProps) {
  return (
    <Disclosure open={open} label={<span className="tm-finding"><StateWord tone={tone}>{severityLabel}</StateWord><strong>{title}</strong><code>{reference}</code></span>}>{detail}</Disclosure>
  );
}
