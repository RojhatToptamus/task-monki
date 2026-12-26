import { useState } from 'react';
import type { AgentPlanStep } from '../../shared/agent';
import { Card } from '../parts/Card';
import { Icon, type IconName } from '../parts/Icon';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { State } from '../parts/State';
import { Text } from '../parts/Text';

export type PlanStepStatus = AgentPlanStep['status'];

export interface PlanListStep {
  step: string;
  status: PlanStepStatus;
}

/**
 * A terminal marker layered onto a specific plan step by the run surface: where a
 * failed run stopped (× on the failing step) or where an interrupted run was
 * stopped ("stopped here"). Kept separate from status so the plan model stays the
 * provider's plan while the card supplies run-outcome context.
 */
export type PlanStepMarker = 'failed' | 'stopped';

export interface PlanListMarker {
  /** Index of the step the marker sits on. */
  index: number;
  kind: PlanStepMarker;
}

const STEP_MARKS = {
  COMPLETED: 'done',
  IN_PROGRESS: 'working',
  PENDING: 'open'
} as const satisfies Record<PlanStepStatus, IconName>;

const MARKER_MARKS = {
  failed: 'failed',
  stopped: 'stopped'
} as const satisfies Record<PlanStepMarker, IconName>;

/**
 * One plan rendered everywhere the same way: a checklist. Its marks are shapes,
 * not colours (a check, a dot, a ring), the way every checklist reads. The plan
 * never spins; the activity beneath it shows the work in flight. A word appears
 * only on the one step where a run stopped or failed.
 */
export function PlanList({
  steps,
  marker
}: {
  steps: PlanListStep[];
  /** Pin a run-outcome marker (failed/stopped) to a single step. */
  marker?: PlanListMarker;
}) {
  return (
    <List ordered>
      {steps.map((step, index) => {
        const mark = marker?.index === index ? marker.kind : undefined;
        const word = planStepStatusLabel(step, mark);
        return <Row key={`${step.status}:${step.step}:${index}`} whole lead={<Icon name={mark ? MARKER_MARKS[mark] : STEP_MARKS[step.status]} size={13} {...(mark ? {} : { label: word })} />}
          name={<Text {...(mark ? {} : step.status === 'IN_PROGRESS' ? { role: 'name' } : { tone: step.status === 'COMPLETED' ? 'quiet' : 'soft' })}>{step.step}</Text>}
          end={mark ? <State tone={mark === 'failed' ? 'failed' : 'waiting'}>{word}</State> : null} />;
      })}
    </List>
  );
}

/**
 * The plan inside a conversation: open while the agent works through it or
 * when a run ended partway, otherwise one line with its progress.
 */
export function PlanCard({ steps: reported, marker, live = false }: {
  steps: PlanListStep[];
  marker?: PlanListMarker;
  live?: boolean;
}) {
  const [userOpen, setUserOpen] = useState<boolean>();
  // An ended turn's plan is the agent's last report: a step it left under way is not under way now.
  const steps = live ? reported : reported.map((step) => (step.status === 'IN_PROGRESS' ? { ...step, status: 'PENDING' as const } : step));
  const done = steps.filter((step) => step.status === 'COMPLETED').length;
  const open = userOpen ?? (live || Boolean(marker));
  return <Card><List><Row name="Plan" end={`${done} of ${steps.length} done`} opens={open} onPress={() => setUserOpen(!open)}><PlanList steps={steps} marker={marker} /></Row></List></Card>;
}

function planStepStatusLabel(step: PlanListStep, marker?: PlanStepMarker): string {
  if (marker === 'failed') {
    return 'Failed';
  }
  if (marker === 'stopped') {
    return 'Stopped here';
  }
  switch (step.status) {
    case 'COMPLETED':
      return 'Completed';
    case 'IN_PROGRESS':
      return 'In progress';
    case 'PENDING':
      return 'Pending';
  }
}
