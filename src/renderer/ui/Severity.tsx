import { isBlockingFinding, type ReviewFindingDismissReason } from '../../shared/contracts';
import { findingLevel } from '../model/findings';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import { Text } from '../parts/Text';

const SETTLED_LABELS: Record<ReviewFindingDismissReason, string> = {
  NOT_A_PROBLEM: 'Marked incorrect',
  ACCEPTED: 'Marked intentional',
  DEFERRED: 'Won’t fix now'
};

export function severityLabel(finding: Pick<ReviewFindingView, 'severity'>): string {
  return findingLevel(finding.severity).label;
}

/** How grave a finding is, as a word in ink: a blocker and a major one must be fixed. `quiet` where it is settled. */
export function Severity({ finding, quiet }: { finding: Pick<ReviewFindingView, 'severity'>; quiet?: boolean }) {
  return <Text role="note" strong tone={!quiet && isBlockingFinding(finding) ? 'failed' : 'quiet'}>{severityLabel(finding)}</Text>;
}

/** How a dismissed finding reads: its reason, and its note when it has one. */
export function settledLabel(finding: ReviewFindingView): string {
  const label = finding.dismissal ? SETTLED_LABELS[finding.dismissal.reason] : 'Dismissed';
  return finding.dismissal?.note ? `${label}: ${finding.dismissal.note}` : label;
}
