import { useRef, useState } from 'react';
import { TextField } from '../parts/TextField';
import { DiffBand, DiffSaid } from '../parts/Diff';
import { Line } from '../parts/Line';
import { Text } from '../parts/Text';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import type { ReviewFindingDismissReason } from '../../shared/contracts';
import { isBlockingFinding } from '../../shared/contracts';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import { Menu, type MenuItem } from '../parts/Menu';
import { Severity, settledLabel, severityLabel } from './Severity';
import { AnswerState, ReopenAnswer, RequestItemAnswer, type ItemAnswer } from './ReviewRound';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import type { ReviewHold } from '../model/reviewRounds';
import { Segmented } from '../parts/Segmented';

/** Why a finding is dismissed: the reviewer is wrong, the code is so on purpose, or it waits. */
const DISMISS_REASON_LABELS: Record<ReviewFindingDismissReason, string> = {
  NOT_A_PROBLEM: 'Incorrect',
  ACCEPTED: 'Intentional',
  DEFERRED: 'Won’t fix now'
};

/**
 * One finding under the line it is about: the reasoning, and Ask and Dismiss on
 * its title line, always visible. Blocker and Major go in the request; a Minor or
 * Nit is added from its title line. Dismissing asks why (incorrect, intentional,
 * or not now), optionally with a note; the next review honours the reason. A
 * dismissed finding folds to a line that keeps the reason. Once the agent
 * answered it in the person's request, its state is the answer, and accepting
 * the answer folds it to a line too. Folded or open, it is one element, so the
 * keys stay on it when it folds or opens.
 */
export function ReviewFindingThread({
  finding, location, about, round, answer, focused, actionable, inRequest, sent, dismissing, onDismissingChange, onFocus, onDismiss, onRestore, onAsk, onToggleInclude, held
}: {
  finding: ReviewFindingView;
  /** Its file and lines, above the files where no row says them. */
  location?: string;
  /** Its lines in words on its title line, where its place does not say them: "Line 12", "Lines 4–9". */
  about?: string;
  /** In a re-review: an earlier finding still open, or one the earlier review did not raise. */
  round?: 'STILL_OPEN' | 'NEW';
  /** The agent's answer to it in the person's latest request. */
  answer?: ItemAnswer;
  focused: boolean;
  actionable: boolean;
  inRequest: boolean;
  /** The agent works on it. */
  sent: boolean;
  dismissing: boolean;
  onDismissingChange(open: boolean): void;
  onFocus(): void;
  onDismiss?(findingId: string, reason: ReviewFindingDismissReason, note?: string): Promise<void>;
  onRestore?(findingId: string): Promise<void>;
  onAsk?(findingId: string): void;
  onToggleInclude?(findingId: string): void;
  /** Why dismissing and restoring wait, such as the task's runner being offline: they keep their place, held. */
  held?: ReviewHold;
}) {
  const [reason, setReason] = useState<ReviewFindingDismissReason>('NOT_A_PROBLEM');
  const [note, setNote] = useState('');
  // Dismissing or restoring, one at a time; a failure stays on the thread, which keeps its input for a retry.
  const decision = useAction<'dismiss' | 'restore'>();
  const rootRef = useRef<HTMLElement>(null);

  const run = (step: 'dismiss' | 'restore', action: () => Promise<void>) => void decision.run(async () => {
    await action();
    onDismissingChange(false);
    setNote('');
    // What was pressed went with the fold, or with the opening: the finding keeps the keys.
    rootRef.current?.focus({ preventScroll: true });
  }, step);

  const and = { 'data-finding-id': finding.id };
  if (finding.state !== 'OPEN') {
    return (
      <DiffBand ref={rootRef} and={and} folded end={<>
        <ActionError error={decision.error} />
        {finding.state === 'DISMISSED' && actionable && onRestore ? (
          <Button state={decision.state('restore')} held={held?.reason} onPress={() => run('restore', () => onRestore(finding.id))}>Restore</Button>
        ) : null}
      </>}>
        <Severity finding={finding} quiet /><Text role="note" struck lines={1} title={finding.title}>{finding.title}</Text><Text role="note" lines={1}>{settledLabel(finding)}</Text>
      </DiffBand>
    );
  }

  if (answer?.accepted) {
    return (
      <DiffBand ref={rootRef} and={and} folded end={<ReopenAnswer answer={answer} />}>
        <Severity finding={finding} quiet /><Text role="note" lines={1} title={finding.title}>{finding.title}</Text><Text role="note">Accepted</Text>
      </DiffBand>
    );
  }

  const blocking = isBlockingFinding(finding);
  const dismissItems: MenuItem[] = [
    ...(Object.keys(DISMISS_REASON_LABELS) as ReviewFindingDismissReason[]).map((value) => ({
      id: value, label: DISMISS_REASON_LABELS[value], onSelect: () => { if (onDismiss) run('dismiss', () => onDismiss(finding.id, value)); }
    })),
    { id: 'note', label: 'With a note…', separated: true, onSelect: () => onDismissingChange(true) }
  ];
  return (
    <DiffBand ref={rootRef} and={and} label={`${severityLabel(finding)} finding: ${finding.title}`} current={focused} earlier={!actionable} onFocus={onFocus}>
      <DiffSaid head={<>
        <Severity finding={finding} />
        {round ? <Text role="note">{round === 'STILL_OPEN' ? 'Still open' : 'New'}</Text> : null}
        <Text role="name">{finding.title}</Text>
        {about ? <Text role="note">{about}</Text> : null}
        {answer ? <AnswerState answer={answer} /> : sent ? <Text role="note">Sent</Text> : null}
      </>} steps={actionable ? <>
        {/* Blocker and Major are in the request already; a suggestion is added here, or under the agent's answer once it has one. */}
        {!blocking && !sent && (!answer || inRequest) && onToggleInclude ? (
          <Button {...(inRequest ? { icon: 'check' } : {})} shortcut="F" pressed={inRequest} onPress={() => onToggleInclude(finding.id)}>{inRequest ? 'In request' : 'Add to request'}</Button>
        ) : null}
        {onAsk ? <IconButton icon="side-chat" label="Ask about this finding" shortcut="A" onPress={() => onAsk(finding.id)} /> : null}
        {onDismiss ? <Menu label="Dismiss this finding" tooltip="Dismiss" side="bottom" icon="close" items={dismissItems} disabled={Boolean(held)} /> : null}
      </> : null}>
        {location ? <Text role="code" tone="quiet">{location}</Text> : null}
        <Text block tone="soft">{finding.explanation}</Text>
        {finding.recommendation ? <Text block>{finding.recommendation}</Text> : null}
      </DiffSaid>
      {answer ? <RequestItemAnswer answer={answer} /> : null}
      {dismissing && onDismiss && !held ? (
        <Line wraps tools onSubmit={() => run('dismiss', () => onDismiss(finding.id, reason, note.trim() || undefined))} end={<>
          <Button onPress={() => onDismissingChange(false)}>Cancel</Button>
          <Button look="main" state={decision.state('dismiss')} submits>Dismiss</Button>
        </>}>
          <Segmented label="Why dismiss it" value={reason} onChange={setReason}
            options={(Object.keys(DISMISS_REASON_LABELS) as ReviewFindingDismissReason[]).map((value) => ({ value, label: DISMISS_REASON_LABELS[value] }))} />
          <TextField label="A note for the next review (optional)" starts maxLength={500} value={note} placeholder="Add a note" onChange={setNote}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onDismissingChange(false); } }} />
        </Line>
      ) : null}
      <ActionError error={decision.error} />
    </DiffBand>
  );
}
