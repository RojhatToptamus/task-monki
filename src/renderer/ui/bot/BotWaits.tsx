import { useState } from 'react';
import type { HostClient } from '../../api/hostClient';
import type { BotWait } from '../../model/bot/botInbox';
import { leadingAnswer, waitsItself } from '../../model/bot/botChat';
import { since } from '../../model/bot/botTime';
import { failureMessage } from '../../model/failureMessage';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Menu } from '../../parts/Menu';
import { Row } from '../../parts/Row';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';
import { laterTimes } from './BotChatCards';
import { MergeStep } from './MergeStep';

/** So many answers have a button in a row of the Inbox, and so many on the card that leads it. The others stand in the menu behind them. */
const ANSWERS = { row: 2, card: 3 };

/** What waits for the person at a bot, as the card that leads the Inbox or as a row of it: the question with its answers, which end it in the bot's chat too. */
export function BotWaitEntry({ client, wait, now, lead: leads = false, onOpen }: {
  client: HostClient;
  wait: BotWait;
  now: number;
  lead?: boolean;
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
  const room = leads ? ANSWERS.card : ANSWERS.row;
  const shown = others.slice(0, room - 1);
  const answer = (index: number) => void step.run(async () => { await ops.answerBotQuestion({ id: question!.id, index }); setAnswered(true); }, String(index));
  const busy = Boolean(step.running) || answered;
  const sorry = step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'The answer was not taken.')}</Text> : undefined;
  const rest = others.slice(shown.length).map(({ label, index }) => ({ id: String(index), label, onSelect: () => answer(index) }));
  const waits = question && !waitsItself(question)
    ? laterTimes(new Date()).map(({ label, at: until }, index) => ({ id: label, label, separated: index === 0 && rest.length > 0, onSelect: () => void step.run(() => ops.putOffQuestion({ id: question.id, until }), 'later') })) : [];
  const later = answers.length && (rest.length || waits.length)
    ? <Menu look="step" side="bottom" trigger={waits.length ? 'Later' : 'More'} label={waits.length ? 'Ask me later' : 'More answers'} disabled={busy} items={[...rest, ...waits]} /> : null;
  const second = shown.map(({ label, index }) => <Button key={index} state={step.state(String(index))} disabled={busy} onPress={() => answer(index)}>{label}</Button>);
  const first = answers.length ? <Button look={leads ? 'main' : 'plain'} state={step.state(String(lead))} disabled={busy} onPress={() => answer(lead)}>{answers[lead]!}</Button> : null;
  const merge = row && !question ? <MergeStep client={client} taskId={row.taskId} /> : null;
  if (leads) {
    return (
      <Card title={words} note={sorry ?? note} steps={<>
        {first}{second}{later}{merge}
        <Button look={first || merge ? 'plain' : 'main'} onPress={() => onOpen(bot.taskId)}>Open the chat</Button>
      </>} />
    );
  }
  return (
    <Row label={`${bot.name} asks: ${words}`} onPress={() => onOpen(bot.taskId)} name={words}
      note={sorry ?? <Text role="note" lines={1}>{note}</Text>}
      end={at ? since(at, now) : null}
      steps={question ? answers.length ? <>{later}{second}{first}</> : undefined : merge ?? undefined} />
  );
}
