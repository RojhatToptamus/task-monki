import { useState } from 'react';
import type { HostClient } from '../../api/hostClient';
import type { BotWait } from '../../model/bot/botInbox';
import { isStep, leadingAnswer } from '../../model/bot/botChat';
import { since } from '../../model/bot/botTime';
import { failureMessage } from '../../model/failureMessage';
import { Button } from '../../parts/Button';
import { Character } from '../../parts/Character';
import { Menu } from '../../parts/Menu';
import { Row } from '../../parts/Row';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';
import { laterTimes } from './BotChatCards';
import { MergeStep } from './MergeStep';

/** So many answers have a button in a row of the Inbox. The others stand in the menu behind them. */
const ANSWERS = 2;

/** What waits for the person at a bot, as a row of the Inbox: the question with its answers, which end it in the bot's chat too. */
export function BotWaitRow({ client, wait, now, onOpen }: {
  client: HostClient;
  wait: BotWait;
  now: number;
  /** Leads to the bot's chat, where the question stands with the field for other words. */
  onOpen(taskId: string): void;
}) {
  const { bot, words, note, at, question, row } = wait;
  const { ops } = client;
  const step = useAction<string>();
  // The row goes when the host says so, and an answer that went out is no question any more.
  const [answered, setAnswered] = useState(false);
  // What a preview runs stands on its card in the chat, and nobody says yes to it without that.
  const answers = question?.kind === 'PERMISSION' || question?.kind === 'PREVIEW' ? [] : question?.answers ?? [];
  const lead = question ? leadingAnswer(question) : 0;
  const others = answers.map((label, index) => ({ label, index })).filter(({ index }) => index !== lead);
  const shown = others.slice(0, ANSWERS - 1);
  const answer = (index: number) => void step.run(async () => { await ops.answerBotQuestion({ id: question!.id, index }); setAnswered(true); }, String(index));
  const busy = Boolean(step.running) || answered;
  return (
    <Row label={`${bot.name} asks: ${words}`} onPress={() => onOpen(bot.taskId)} name={words} lead={bot.character === 'none' ? undefined : <Character kind={bot.character} body={28} state="asks" />}
      note={step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'The answer was not taken.')}</Text> : <Text role="note" lines={1}>{note}</Text>}
      end={at ? <Text role="note">{since(at, now)}</Text> : null}
      steps={question ? answers.length ? <>
        {isStep(question) && others.length < ANSWERS ? null : <Menu look="step" side="bottom" trigger="Later" label="Ask me later" disabled={busy} items={[
          ...others.slice(shown.length).map(({ label, index }) => ({ id: String(index), label, onSelect: () => answer(index) })),
          ...laterTimes(new Date()).map(({ label, at: until }, index) => ({ id: label, label, separated: index === 0 && others.length > shown.length, onSelect: () => void step.run(() => ops.putOffQuestion({ id: question.id, until }), 'later') }))
        ]} />}
        {shown.map(({ label, index }) => <Button key={index} state={step.state(String(index))} disabled={busy} onPress={() => answer(index)}>{label}</Button>)}
        <Button state={step.state(String(lead))} disabled={busy} onPress={() => answer(lead)}>{answers[lead]!}</Button>
      </> : undefined : row ? <MergeStep client={client} taskId={row.taskId} /> : undefined} />
  );
}
