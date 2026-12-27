import { createContext, useContext, useState } from 'react';
import type { Servers } from '../api/platform/platform';
import { Button } from '../parts/Button';
import { Card } from '../parts/Card';
import { Dialog } from '../parts/Dialog';
import { Empty } from '../parts/Empty';
import { Field } from '../parts/Field';
import { Menu } from '../parts/Menu';
import { Presence } from '../parts/presence';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { State } from '../parts/State';
import { TextField } from '../parts/TextField';
import { useAction } from '../parts/useAction';
import { SettingsList } from './settingsList';

const THIS_COMPUTER = 'This computer';

/** The person's servers, where the platform has them. */
export const ServersContext = createContext<Servers | undefined>(undefined);

/** Which computer shows, in the window's bar: what the person sees must always say it. With no server there is only one. */
export function ComputerMenu({ servers, onSettings }: { servers: Servers; onSettings(): void }) {
  const { names, shown } = servers;
  if (!names.length) return null;
  const name = shown ?? THIS_COMPUTER;
  return (
    <Menu label={`Computer: ${name}`} trigger={name} side="bottom" selection="single" choices="Computer" items={[
      ...[undefined, ...names].map((server) => ({ id: server ?? '', label: server ?? THIS_COMPUTER, pressed: server === shown, onSelect: () => { if (server !== shown) void servers.show(server); } })),
      { id: 'settings', label: 'Manage servers', separated: true, onSelect: onSettings }
    ]} />
  );
}

/** The host that shows could not take the last words, and no other place has them. */
export function LeaveWordsDialog({ host, onStay, onLeave }: { host: string; onStay(): void; onLeave(): void }) {
  return (
    <Dialog title={`Leave ${host}?`} width="question" detail={`Your last words are not saved on ${host}.`} close="Stay" onClose={onStay}
      action={<Button look="danger" onPress={onLeave}>Leave without them</Button>} />
  );
}

/** Settings › Servers: each server with the step that shows it, and one more by its name. */
export function ServersSettings() {
  const servers = useContext(ServersContext)!;
  const [adding, setAdding] = useState(false);
  const show = useAction();
  return (
    <Section title="Servers" steps={<Button icon="plus" onPress={() => setAdding(true)}>Add server</Button>}>
      {servers.names.length ? (
        <SettingsList>
          {[undefined, ...servers.names].map((server) => (
            <Row key={server ?? ''} name={server ?? THIS_COMPUTER} {...(server === servers.shown ? { end: <State>Shown now</State> }
              : { steps: <Button label={`Show ${server ?? THIS_COMPUTER}`} state={show.state(server ?? '')} busy="Opening…" onPress={() => void show.run(() => servers.show(server), server ?? '')}>Show</Button> })} />
          ))}
        </SettingsList>
      ) : <Card><Empty>No servers</Empty></Card>}
      <Presence>{adding ? <AddServerDialog servers={servers} onClose={() => setAdding(false)} /> : null}</Presence>
    </Section>
  );
}

function AddServerDialog({ servers, onClose }: { servers: Servers; onClose(): void }) {
  const [name, setName] = useState('');
  const add = useAction();
  return (
    <Dialog title="Add server" width="question" step={add} onClose={onClose}
      onSubmit={() => { if (name.trim()) void add.run(() => servers.add(name.trim())); }}
      action={<Button look="main" state={add.state()} busy="Adding…" submits disabled={!name.trim()}>Add</Button>}>
      <Field label="SSH host" help="An agent there can reach everything that this account can reach.">
        <TextField value={name} placeholder="my-server" disabled={Boolean(add.running)} autoComplete="off" onChange={setName} />
      </Field>
    </Dialog>
  );
}
