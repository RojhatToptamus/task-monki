import { createContext, useContext, useEffect, useState } from 'react';
import type { HostClient } from '../api/hostClient';
import type { Servers } from '../api/platform/platform';
import { failureMessage } from '../model/failureMessage';
import { Button } from '../parts/Button';
import { Card } from '../parts/Card';
import { ConfirmDialog, Dialog } from '../parts/Dialog';
import { Empty } from '../parts/Empty';
import { Field } from '../parts/Field';
import { Menu, type MenuItem } from '../parts/Menu';
import { Presence } from '../parts/presence';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { State } from '../parts/State';
import { Text } from '../parts/Text';
import { TextField } from '../parts/TextField';
import { useAction } from '../parts/useAction';
import { RailChoice } from '../parts/Window';
import { useNotify } from './NotifyContext';
import { SettingsList } from './settingsList';


const THIS_COMPUTER = 'This computer';

/** The person's servers, where the platform has them. */
export const ServersContext = createContext<Servers | undefined>(undefined);

/** Which computer shows, at the foot of the rail: what the person sees must always say it. With no server there is only one. */
export function ComputerMenu({ servers, onSettings }: { servers: Servers; onSettings(): void }) {
  const { names, shown } = servers;
  if (!names.length) return null;
  const name = shown ?? THIS_COMPUTER;
  return (
    <RailChoice chosen={name}><Menu label={`Computer: ${name}`} icon="desktop" side="top" align="start" selection="single" choices="Computer" items={[
      ...[undefined, ...names].map((server) => ({ id: server ?? '', label: server ?? THIS_COMPUTER, pressed: server === shown, onSelect: () => { if (server !== shown) void servers.show(server); } })),
      { id: 'settings', label: 'Manage servers', separated: true, onSelect: onSettings }
    ]} /></RailChoice>
  );
}

/** The host that shows could not take the last words, and no other place has them. */
export function LeaveWordsDialog({ host, onStay, onLeave }: { host: string; onStay(): void; onLeave(): void }) {
  return (
    <Dialog title={`Leave ${host}?`} width="question" detail={`Your last words are not saved on ${host}.`} close="Stay" onClose={onStay}
      action={<Button look="danger" onPress={onLeave}>Leave without them</Button>} />
  );
}

/** What goes with a server's host, as the page of that server counts it. */
interface Going { name: string; tasks: number; chats: number; working: number }

/**
 * Settings › Servers: each server with the step that shows it, and one more by its name. The two ways to remove one are
 * in its menu: from this app alone, or with all of Task Monki from the server that shows. `host`: that server's, while it answers.
 */
export function ServersSettings({ host }: { host?: HostClient | undefined }) {
  const servers = useContext(ServersContext)!;
  const notify = useNotify();
  const [adding, setAdding] = useState(false);
  const [going, setGoing] = useState<Going>();
  const show = useAction();
  const [withGitHub, setWithGitHub] = useState<readonly string[]>([]);
  useEffect(() => {
    let live = true;
    void servers.withGitHub().then((names) => { if (live) setWithGitHub(names); }, () => undefined);
    return () => { live = false; };
  }, [servers]);
  const disallow = async (name: string) => {
    await servers.disallowGitHub(name);
    setWithGitHub((names) => names.filter((kept) => kept !== name));
    notify(`${name} cannot use GitHub any more.`, 'success');
  };
  const count = async (name: string) => {
    const [{ tasks }, chats] = await Promise.all([host!.ops.getBoardSnapshot(), host!.ops.listChats({})]);
    const works = (chat: { state: string }) => chat.state === 'WORKING' || chat.state === 'NEEDS_PERSON';
    setGoing({
      name, tasks: tasks.length, chats: chats.filter(({ kind }) => kind === 'TALK').length,
      working: chats.flatMap((chat) => [chat, ...chat.sides]).filter(works).length
    });
  };
  const menu = (name: string): MenuItem[] => [
    ...(withGitHub.includes(name) ? [{ label: 'Take back GitHub access', onSelect: () => void disallow(name).catch((error: unknown) => notify(failureMessage(error, 'The access could not be taken back.'), 'error')) }] : []),
    { label: 'Remove from this app', onSelect: () => void servers.forget(name).catch((error: unknown) => notify(failureMessage(error, 'The server could not be removed.'), 'error')) },
    {
      label: 'Delete from server', danger: true, separated: true,
      // The person sees first what goes.
      ...(name !== servers.shown ? { disabled: true, disabledReason: 'Show it first.' } : host ? {} : { disabled: true, disabledReason: 'There is no connection to it.' }),
      onSelect: () => void count(name).catch((error: unknown) => notify(failureMessage(error, 'The server did not say what it holds.'), 'error'))
    }
  ];
  return (
    <Section title="Servers" steps={<Button icon="plus" onPress={() => setAdding(true)}>Add server</Button>}>
      {servers.names.length ? (
        <SettingsList>
          {[undefined, ...servers.names].map((server) => {
            const name = server ?? THIS_COMPUTER;
            return (
              <Row key={server ?? ''} name={name} {...(server === servers.shown ? { end: <State>Shown now</State> } : {})} steps={<>
                {server === servers.shown ? null : <Button label={`Show ${name}`} state={show.state(name)} busy="Opening…" onPress={() => void show.run(() => servers.show(server), name)}>Show</Button>}
                {server ? <Menu label={`Actions for ${server}`} tooltip="More" side="bottom" items={menu(server)} /> : null}
              </>} />
            );
          })}
        </SettingsList>
      ) : <Card><Empty>No servers</Empty></Card>}
      <Presence>{adding ? <AddServerDialog servers={servers} onClose={() => setAdding(false)} /> : null}</Presence>
      <Presence>{going ? <DeleteServerDialog going={going} servers={servers} onClose={() => setGoing(undefined)} /> : null}</Presence>
    </Section>
  );
}

function DeleteServerDialog({ going: { name, tasks, chats, working }, servers, onClose }: { going: Going; servers: Servers; onClose(): void }) {
  const remove = useAction();
  const work = [tasks ? counted(tasks, 'task') : '', chats ? counted(chats, 'chat') : ''].filter(Boolean).join(' and ');
  const goes = `This deletes ${work ? `${work}, ` : ''}the settings and the agents' sign-ins there.`;
  const ends = working ? ` ${counted(working, 'running turn')} ${working === 1 ? 'ends' : 'end'}.` : '';
  return (
    <ConfirmDialog title={`Delete Task Monki from ${name}?`} action={remove} confirmLabel="Delete from server" busyLabel="Deleting…" onCancel={onClose} onConfirm={() => servers.delete(name)}
      body={`${goes}${ends}`}>
      <Text role="note">Projects stay in their folders with their branches, and worktrees in ~/.task-monki/worktrees.</Text>
    </ConfirmDialog>
  );
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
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
