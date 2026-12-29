import { useRef, useState } from 'react';
import type { BotPermission } from '../../../shared/bot';
import type { HostClient } from '../../api/hostClient';
import { ACT_WORDS, neverLine } from '../../model/bot/botChat';
import { comingTime, listNames } from '../../model/formatting';
import { failureMessage } from '../../model/failureMessage';
import { Button } from '../../parts/Button';
import { Float } from '../../parts/Float';
import { Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { Presence } from '../../parts/presence';
import { Row } from '../../parts/Row';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';

/** Until when a bot may do what, at the end of the window's bar: all of it in one place, and one press that ends it. */
export function BotAllowed({ client, permission, projects, onEnded }: {
  client: HostClient;
  permission: BotPermission & { endsAt: string };
  projects: ReadonlyArray<{ id: string; name: string }>;
  onEnded(): Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement>(null);
  const ending = useAction();
  const until = comingTime(permission.endsAt);
  const names = projects.filter(({ id }) => permission.repositoryIds.includes(id)).map(({ name }) => name);
  return <>
    <Button ref={opener} opens={open} onPress={() => setOpen(!open)}>{`Allowed until ${until}`}</Button>
    <Presence>{open ? (
      <Float at="bar" label={`Until ${until} I can`} title={`Until ${until} I can`} opener={opener} onClose={() => setOpen(false)}>
        <List label={`Until ${until} I can`}>{permission.acts.map((act) => <Row key={act} whole name={ACT_WORDS[act]} />)}</List>
        <Text role="note">In {names.length ? listNames(names, names.length) : 'no project'}. {neverLine(permission)}</Text>
        <Line><Button state={ending.state()} busy="Ending…" onPress={() => void ending.run(async () => { await client.ops.takeBackBotPermission({ id: permission.id }); await onEnded(); })}>End now</Button></Line>
        {ending.error ? <Text role="note" tone="failed" live="now">{failureMessage(ending.error, 'It did not end.')}</Text> : null}
      </Float>
    ) : null}</Presence>
  </>;
}
