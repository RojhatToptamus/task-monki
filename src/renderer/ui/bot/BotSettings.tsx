import { useState } from 'react';
import type { BotAlways, BotPage, BotSummary } from '../../../shared/bot';
import type { UpdateBotRequest } from '../../../shared/host/operations/bots';
import type { HostClient } from '../../api/hostClient';
import { botAgents, noVoiceReason, withModel } from '../../model/chat/chatAgents';
import { listNames } from '../../model/formatting';
import { Button } from '../../parts/Button';
import { Character, Sits } from '../../parts/Character';
import { ConfirmDialog } from '../../parts/Dialog';
import { Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { Menu } from '../../parts/Menu';
import { Presence } from '../../parts/presence';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Segmented } from '../../parts/Segmented';
import { Skeleton } from '../../parts/Skeleton';
import { Stack } from '../../parts/Stack';
import { Switch } from '../../parts/Switch';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';
import { Notice } from '../../parts/Notice';
import type { ChatAgents } from '../chat/chatHost';
import { useChatStep } from '../chat/useChatStep';
import { ModelMenu } from '../ModelMenu';
import { SettingsList, SettingsSkeleton } from '../settingsList';
import { LookDialog } from './LookDialog';
import { lower } from '../../model/bot/botWords';
import { useBotPage, useBots, useBotUsage } from './useBots';

interface BotSettingsProps {
  client: HostClient;
  agents: ChatAgents | undefined;
  projects: ReadonlyArray<{ id: string; name: string }>;
  onNewBot(): void;
}

/** The bots of this computer: the main one with its four settings, and the others in a row each. All else is said in the chat. */
export function BotSettings(props: BotSettingsProps) {
  const { client, onNewBot } = props;
  const { value: bots, error } = useBots(client);
  const [open, setOpen] = useState<string>();
  const main = bots?.find((bot) => bot.main);
  const others = bots?.filter((bot) => !bot.main) ?? [];
  if (!bots) return <Section title="Bots">{error ? <Notice>{error}</Notice> : <SettingsSkeleton />}</Section>;
  // Without Git the first one could not be made yet.
  if (!main) return <Section title="Bots"><Text>The bot comes once this computer has Git.</Text></Section>;
  const names = bots.map(({ name }) => name);
  return <>
    <Main {...props} bot={main} names={names} />
    <Section title="Other bots" steps={<Button icon="plus" held={bots.length >= 5 ? 'You can have 5 bots' : undefined} onPress={onNewBot}>New bot</Button>}>
      {others.length ? <SettingsList label="Other bots">{others.map((bot) => <Other key={bot.id} {...props} bot={bot} names={names} open={open === bot.id} onOpen={() => setOpen(open === bot.id ? undefined : bot.id)} />)}</SettingsList> : <Text tone="quiet">None yet</Text>}
    </Section>
  </>;
}

function Main({ bot, names, ...props }: BotSettingsProps & { bot: BotSummary; names: readonly string[] }) {
  const { value: read } = useBotPage(props.client, bot.id);
  const share = useBotUsage(props.client, bot.id).value?.percent;
  return (
    <Section label={bot.name}>
      <Sits id={bot.id} still title={bot.name} step={read ? <Look client={props.client} bot={bot} names={names} /> : null} kind={bot.character === 'none' ? undefined : bot.character} body={56} state={bot.state === 'OFF' ? 'off' : 'here'} label={bot.name}>
        {read ? <SettingsList label={bot.name}><Rules {...props} page={read.page} /></SettingsList> : <SettingsSkeleton />}
      </Sits>
      <Text role="note">Anything else, such as when it may notify you, you can tell it in the chat.{share === undefined ? '' : ` It used ${share}% of all tokens this week.`}</Text>
    </Section>
  );
}

/** Its name and its character. */
function Look({ client, bot, names }: { client: HostClient; bot: BotSummary; names: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onPress={() => setOpen(true)}>Name and look…</Button>
    <Presence>{open ? <LookDialog name={bot.name} character={bot.character} taken={names.filter((name) => name !== bot.name)} onClose={() => setOpen(false)} onSave={async (look) => { await client.ops.updateBot({ botId: bot.id, ...look }); setOpen(false); }} /> : null}</Presence>
  </>;
}

const ALWAYS: ReadonlyArray<{ act: BotAlways; label: string }> = [{ act: 'PREVIEW', label: 'Run previews' }, { act: 'PUSH', label: 'Push and open pull requests' }];

/** What a bot talks through, what its agents may do and what it does by itself. Rights stand here, because words cannot give them. */
function Rules({ client, agents, page }: Pick<BotSettingsProps, 'client' | 'agents'> & { page: BotPage }) {
  const { bot, voice } = page;
  const { ops } = client;
  const act = useChatStep();
  const change = (next: Omit<UpdateBotRequest, 'botId'>) => act(ops.updateBot({ botId: bot.id, ...next }), 'It was not saved.');
  const able = agents && botAgents(agents);
  const speaks = voice?.runtimeId ? { ...voice, runtimeId: voice.runtimeId } : undefined;
  const allowed = ALWAYS.filter(({ act: one }) => bot.always.includes(one));
  return <>
    <Row name="Talks through" steps={able && speaks ? (
      <ModelMenu label="Talks through" look="field" side="bottom" agents={able} value={speaks} marks limits={{ agent: noVoiceReason }}
        onChange={(choice) => act(ops.updateChat({ taskId: bot.taskId, settings: withModel(able, speaks, choice) }), 'It was not saved.')} onEffort={(reasoningEffort) => act(ops.updateChat({ taskId: bot.taskId, settings: { ...speaks, reasoningEffort } }), 'It was not saved.')} />
    ) : <Text tone="quiet">{agents ? 'No agent yet' : null}</Text>} />
    <Row name="Access for agents" steps={<Segmented label="Access for agents" value={bot.access} onChange={(access) => change({ access })} options={[{ value: 'ASK', label: 'Ask me' }, { value: 'REVIEWED', label: 'Approve for me' }]} />} />
    <Row name="Without asking" steps={<Menu look="field" side="bottom" closeOnSelect={false} label="Without asking" trigger={allowed.map(({ label }, index) => (index ? lower(label) : label)).join(', ') || 'Nothing'} items={ALWAYS.map(({ act: one, label }) => ({
      id: one, label, pressed: bot.always.includes(one), onSelect: () => change({ always: bot.always.includes(one) ? bot.always.filter((other) => other !== one) : [...bot.always, one] })
    }))} />} />
    <Row name={`Use ${bot.name}`} steps={<Switch label={`Use ${bot.name}`} checked={bot.state !== 'OFF'} onChange={(on) => (on ? act(ops.beginBot({ botId: bot.id, noteIds: [] }), 'It was not turned on.') : change({ state: 'OFF' }))} />} />
  </>;
}

/** Another bot: what it is for and where, the same settings, and the way to delete it. */
function Other({ bot, names, open, onOpen, projects, ...props }: BotSettingsProps & { bot: BotSummary; names: readonly string[]; open: boolean; onOpen(): void }) {
  const { client } = props;
  const read = useBotPage(client, bot.id).value;
  const act = useChatStep();
  const deleting = useAction();
  const [asks, setAsks] = useState(false);
  const ids = read?.page.bot.repositoryIds;
  const where = !read ? undefined : ids ? listNames(projects.filter(({ id }) => ids.includes(id)).map(({ name }) => name)) || 'No project' : 'All projects';
  return (
    <Row name={bot.name} lead={bot.character === 'none' ? undefined : <Character kind={bot.character} body={32} state={bot.state === 'OFF' ? 'off' : 'here'} />} note={bot.damaged ? 'Its record is damaged, so it is off' : where} end={bot.state === 'OFF' && !bot.damaged ? 'Off' : undefined} opens={open} onPress={onOpen}>
      {!read ? <Skeleton /> : <Stack gap="items">
        {bot.damaged ? null : <>
          <Purpose key={read.page.bot.purpose} purpose={read.page.bot.purpose ?? ''} onSave={(purpose) => act(client.ops.updateBot({ botId: bot.id, purpose }), 'It was not saved.')} />
          <List label={`Settings of ${bot.name}`}>
            <Row name="Projects" steps={<Menu look="field" side="bottom" closeOnSelect={false} label="Projects" trigger={where} items={[
              { id: 'all', label: 'All projects', pressed: !ids, onSelect: () => act(client.ops.updateBot({ botId: bot.id, repositoryIds: ids ? null : projects.slice(0, 1).map(({ id }) => id) }), 'It was not saved.') },
              ...projects.map(({ id, name }, index) => ({ id, label: name, pressed: ids?.includes(id) ?? false, separated: index === 0, onSelect: () => {
                const next = !ids ? [id] : ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
                if (next.length) act(client.ops.updateBot({ botId: bot.id, repositoryIds: next }), 'It was not saved.');
              } }))
            ]} />} />
            <Rules client={client} agents={props.agents} page={read.page} />
          </List>
        </>}
        <Line end={<>{bot.damaged ? null : <Look client={client} bot={bot} names={names} />}<Button look="danger" onPress={() => setAsks(true)}>Delete…</Button></>} />
      </Stack>}
      <Presence>{asks ? <ConfirmDialog title={`Delete ${bot.name}?`} body="Its chat, goals and promises go. Notes and tasks stay. This cannot be undone." confirmLabel={`Delete ${bot.name}`} busyLabel="Deleting…" action={deleting} onCancel={() => setAsks(false)} onConfirm={() => client.ops.deleteBot({ botId: bot.id })} /> : null}</Presence>
    </Row>
  );
}

/** What a bot is for. It is kept as the person leaves the field. */
function Purpose({ purpose, onSave }: { purpose: string; onSave(purpose: string): void }) {
  const [words, setWords] = useState(purpose);
  return <TextField label="Purpose" value={words} onChange={setWords} lines={3} maxLength={1_000} onBlur={() => { if (words.trim() && words.trim() !== purpose) onSave(words.trim()); else setWords(purpose); }} />;
}
