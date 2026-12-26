import type { AgentUserInputRequest, InteractionRequestRecord } from '../../shared/contracts';
import { Group } from '../parts/Group';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';

/** The interaction owns this answer; provider tool output is not a second conversation entry. */
export function UserInputSummary({ interaction }: { interaction: InteractionRequestRecord }) {
  if (interaction.type !== 'USER_INPUT') return null;
  const answers = interaction.decision?.interactionType === 'USER_INPUT' ? interaction.decision.answers : undefined;
  const status = interaction.status === 'RESOLVED' ? undefined
    : interaction.status === 'RESPONDING' ? 'Confirmation pending'
    : answers ? 'Not confirmed' : undefined;
  return <Group label="Your answers">
    <Stack>
      {(interaction.request as AgentUserInputRequest).questions.map((question) => <Stack key={question.id} gap="lines">
        <Text block role="note">{question.question}</Text>
        <Text block>{answers?.[question.id]?.join('; ') || 'Not answered'}</Text>
      </Stack>)}
      {status ? <Text block role="note" live>{status}</Text> : null}
    </Stack>
  </Group>;
}
