import { useEffect, useState, type ReactNode } from 'react';
import type { BotPage } from '../../../shared/bot';
import { BOT_EXTENSION } from '../../../shared/agentExecutionSupport';
import type { BotImport } from '../../../shared/host/operations/bots';
import { agentName, noVoiceReason, takesWork } from '../../model/chat/chatAgents';
import { failureMessage } from '../../model/failureMessage';
import { listNames, pluralize } from '../../model/formatting';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Sits } from '../../parts/Character';
import { Line } from '../../parts/Line';
import { Menu } from '../../parts/Menu';
import { Page } from '../../parts/Page';
import { Presence } from '../../parts/presence';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { useAction } from '../../parts/useAction';
import type { HostClient } from '../../api/hostClient';
import type { ChatAgents } from '../chat/chatHost';
import { useWindowWidth } from '../chat/listFrame';
import { NewProjectDialog, type ProjectMaker } from '../NewProjectDialog';
import { BringNotes, importedFrom } from './BringNotes';

/**
 * The first page of a bot: what it does for the person, what it works with, and one press that starts it. Each row has an answer
 * already. Where something is missing without which it cannot begin, the step for that is the main one.
 */
export function BotFirst({ strip, client, page, voice, agents, projects, maker, onConnect, onAgents, onStarted }: {
  strip: ReactNode;
  client: HostClient;
  page: BotPage;
  /** An agent is connected that can speak for it. */
  voice: boolean;
  agents: ChatAgents | undefined;
  projects: ReadonlyArray<{ id: string; name: string }>;
  maker: ProjectMaker;
  onConnect: (() => void) | undefined;
  onAgents(): void;
  /** It began, or the person does not want it. */
  onStarted(begins: boolean): Promise<unknown>;
}) {
  const { bot } = page;
  const { ops } = client;
  const [chosen, setChosen] = useState<readonly string[]>();
  const [found, setFound] = useState<BotImport>();
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [picking, setPicking] = useState(false);
  const step = useAction<'start' | 'off' | 'folder'>();
  const small = useWindowWidth() < 1_000 ? { body: 120 } : { body: 168 };
  useEffect(() => {
    let current = true;
    // Without notes from before there is nothing to choose, and no row.
    ops.readBotImport().then((read) => {
      if (!current) return;
      setFound(read);
      setNotes(read.notes.filter((note) => note.chosen).map(({ id }) => id));
    }, () => undefined);
    return () => { current = false; };
  }, [ops]);
  const kind = bot.character === 'none' ? undefined : bot.character;
  const perch = { id: bot.id, kind, label: `${bot.name} ${voice ? 'is here' : 'can’t answer now'}` };
  if (!voice) {
    // One that is connected and cannot speak says why, or the person would connect it again.
    const why = agents?.runtimes.filter(({ preflight }) => preflight.capabilities.extensions[BOT_EXTENSION]?.maturity === 'unsupported' && takesWork(agents, preflight.runtime.id)).map(noVoiceReason).find(Boolean);
    return <Page width="card" strip={strip}>
      <Sits {...perch} body={120} state="off"><Card title={`${bot.name} needs an agent`} note={why ?? 'Connect Claude or Codex to get started.'} steps={onConnect ? <Button look="main" onPress={onConnect}>Connect an agent</Button> : null} /></Sits>
    </Page>;
  }
  const names = agents?.runtimes.map(({ preflight }) => preflight.runtime.id).filter((id) => takesWork(agents, id)).map((id) => agentName(agents, id)) ?? [];
  const all = !chosen || chosen.length === projects.length;
  const start = () => step.run(async () => {
    await ops.beginBot({ botId: bot.id, ...(all ? {} : { repositoryIds: [...chosen!] }), noteIds: [...notes] });
    await onStarted(true);
  }, 'start');
  const folder = () => step.run(async () => { await maker.add?.(); }, 'folder');
  const [making, setMaking] = useState<string>();
  const off = () => step.run(async () => {
    await ops.updateBot({ botId: bot.id, state: 'OFF' });
    await onStarted(false);
  }, 'off');
  const busy = Boolean(step.running);
  return <Page width="card" strip={strip}>
    <Sits {...perch} {...small} state="here">
      <Card title={bot.name} note={bot.purpose ?? 'Takes work off your hands: starts tasks, follows them through, and tells you when something needs you.'} steps={<>
        {projects.length ? <Button look="main" state={step.state('start')} disabled={busy} onPress={() => void start()}>Get started</Button>
          : <>
            <Button look="main" state={step.state('folder')} disabled={busy} onPress={() => void folder()}>Choose a folder…</Button>
            <Button disabled={busy} onPress={() => void maker.place().then(setMaking, () => undefined)}>New project…</Button>
          </>}
        <Button state={step.state('off')} disabled={busy} onPress={() => void off()}>Not now</Button>
      </>}>
        <Stack gap="items">
          <Line end={projects.length ? (
            <Menu look="step" closeOnSelect={false} label="Projects" side="bottom" trigger={all && projects.length > 1 ? `All ${projects.length}` : all ? projects[0]!.name : listNames(projects.filter(({ id }) => chosen!.includes(id)).map(({ name }) => name))}
              items={projects.map(({ id, name }) => ({ id, label: name, pressed: all || chosen!.includes(id), onSelect: () => {
                const now = all ? projects.map((project) => project.id) : chosen!;
                const next = now.includes(id) ? now.filter((other) => other !== id) : [...now, id];
                if (next.length) setChosen(next);
              } }))} />
          ) : <Text role="note">None yet</Text>}><Text>Projects</Text></Line>
          {names.length ? <Line end={<Button onPress={onAgents}>{names.join(', ')}</Button>}><Text>Agents it can use</Text></Line> : null}
          {found?.notes.length ? <Line end={<Button onPress={() => setPicking(true)}>{notes.length ? `${pluralize(notes.length, 'note')} from ${importedFrom(found)}` : 'No notes'}</Button>}><Text>Memory</Text></Line> : null}
        </Stack>
        {step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'That did not work.')}</Text> : null}
      </Card>
    </Sits>
  <Presence>{picking && found ? <BringNotes found={found} projects={projects} chosen={notes} onClose={() => setPicking(false)} onChoose={(next) => { setNotes(next); setPicking(false); }} /> : null}</Presence>
  <Presence>{making !== undefined ? <NewProjectDialog maker={maker} place={making} onClose={() => setMaking(undefined)} onMade={() => setMaking(undefined)} /> : null}</Presence></Page>;
}
