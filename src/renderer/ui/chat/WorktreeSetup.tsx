import { useId, useRef, useState, type RefObject } from 'react';
import type { WorktreeSetup } from '../../../shared/contracts';
import { SETUP_STOPPED } from '../../../shared/worktreeSetup';
import { Button } from '../../parts/Button';
import { Code } from '../../parts/Code';
import { Opened, OpenLine } from '../../parts/Disclosure';
import { Mark } from '../../parts/Mark';
import { ActionError, Notice } from '../../parts/Notice';
import { Stack } from '../../parts/Stack';
import { Steps } from '../../parts/steps';
import { Text } from '../../parts/Text';
import { LiveLines, TurnEnd } from '../../parts/Thread';
import { useAction } from '../../parts/useAction';
import { useClock } from './useClock';

/** A setup that waits for the person holds the message: it failed, with what it printed, or it would run the code of a pull request. */
export function SetupQuestion({ setup, onRun }: { setup: WorktreeSetup; onRun?(intent: 'RUN' | 'SKIP'): Promise<void> }) {
  const action = useAction<'RUN' | 'SKIP'>();
  const run = (intent: 'RUN' | 'SKIP') => { if (onRun) void action.run(() => onRun(intent), intent); };
  const failed = setup.status === 'FAILED';
  return (
    <Stack gap="items" label="Setup">
      {setup.reason === SETUP_STOPPED ? <Text block tone="quiet">{setup.reason}</Text> : failed ? <Notice>{setup.reason ?? (setup.exitCode !== undefined ? `Setup failed with exit code ${setup.exitCode}.` : 'Setup failed.')}</Notice>
        : <Text block>The setup of this worktree would run code of the pull request.</Text>}
      {failed && setup.log ? <Code label="Setup output" from="end">{setup.log}</Code> : null}
      <ActionError error={action.error} />
      {onRun ? (
        <Steps>
          <Button state={action.state('RUN')} busy="Running…" disabled={Boolean(action.running)} onPress={() => run('RUN')}>{failed ? 'Run setup again' : 'Run setup'}</Button>
          <Button state={action.state('SKIP')} disabled={Boolean(action.running)} onPress={() => run('SKIP')}>Go on without setup</Button>
        </Steps>
      ) : null}
    </Stack>
  );
}

/** The setup that runs now, in the words and at the place of a turn that works. It opens once the command wrote something. */
export function RunningSetup({ setup }: { setup: WorktreeSetup }) {
  const [open, setOpen] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  const clock = useClock(setup.startedAt ?? '');
  const id = useId();
  return (
    <TurnEnd last now={(
      <OpenLine live lead={<Mark work="running" words={words as RefObject<HTMLElement | null>} />} wordsRef={words} end={clock} open={open} controls={id}
        {...(open || setup.log ? { onPress: () => setOpen(!open) } : {})}>Setting up the worktree</OpenLine>
    )}>
      <Opened id={id} open={open}><LiveLines text={setup.log ?? ''} /></Opened>
    </TurnEnd>
  );
}
