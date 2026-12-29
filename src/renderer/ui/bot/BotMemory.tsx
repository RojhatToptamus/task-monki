import { useState, type KeyboardEvent } from 'react';
import { noteSort, type BotNote, type BotPage } from '../../../shared/bot';
import type { BotImport, NoteSpread, SaveBotNoteRequest } from '../../../shared/host/operations/bots';
import type { HostClient } from '../../api/hostClient';
import type { NameSources } from '../../model/bot/botNames';
import { rowOf } from '../../model/bot/botNames';
import { countsWhere, noteGroups, sourceLine, spreadLine } from '../../model/bot/botNotes';
import { failureMessage } from '../../model/failureMessage';
import { Button } from '../../parts/Button';
import { Dialog } from '../../parts/Dialog';
import { Empty } from '../../parts/Empty';
import { Line } from '../../parts/Line';
import { Ended, Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Menu } from '../../parts/Menu';
import { Notice } from '../../parts/Notice';
import { Presence } from '../../parts/presence';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Skeleton } from '../../parts/Skeleton';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';
import { useNotify } from '../NotifyContext';
import { useChatStep } from '../chat/useChatStep';
import { BringNotes } from './BringNotes';
import { useBotNotes } from './useBots';
import { useWayBack } from './useWayBack';

const NEW = 'new';

/** What the bots know about the person and the projects: one sentence for each note, which is corrected where it stands. */
export function BotMemory({ client, page, names, open: first }: {
  client: HostClient;
  page: BotPage;
  names: NameSources;
  /** The note that somebody was led to. */
  open?: string | undefined;
}) {
  const { ops } = client;
  const { projects } = names;
  const bot = page.bot.name;
  const { value: notes, error, refresh } = useBotNotes(client);
  const act = useChatStep();
  const notify = useNotify();
  const [open, setOpen] = useState<string | undefined>(first);
  const back = useWayBack();
  const close = () => { back.leave(open && notes?.some(({ id }) => id === open) ? open : NEW); setOpen(undefined); };
  /** What the change of a note did, under the note with these words. */
  const [done, setDone] = useState<{ text: string; words: string }>();
  const [forgotten, setForgotten] = useState<BotNote[]>();
  const [found, setFound] = useState<BotImport>();
  if (!notes) return error ? <Notice place="page">{error}</Notice> : <Skeleton />;
  const taskOf = (taskId: string) => {
    const row = rowOf(page, taskId);
    const title = row?.title ?? names.tasks.find((task) => task.taskId === taskId)?.title;
    return title === undefined ? undefined : { title, ...(row ? { use: row.use } : {}) };
  };
  const save = async (request: SaveBotNoteRequest) => {
    const spread = await ops.saveBotNote(request);
    await refresh();
    // A corrected note is another one, with these words.
    back.leave(request.text);
    setOpen(undefined);
    setDone({ text: request.text, words: spreadLine('Saved', spread, taskOf) });
  };
  const forget = async (note: BotNote) => {
    const spread: NoteSpread = await ops.forgetBotNote({ id: note.id });
    back.leave(NEW);
    setOpen(undefined);
    await refresh();
    notify(spreadLine('Note forgotten', spread, taskOf), 'success', { label: 'Undo', onSelect: () => act(ops.restoreBotNote({ id: note.id }).then(refresh), 'The note did not come back.') });
  };
  const more = <Menu label="More about notes" side="bottom" items={[
      { id: 'forgotten', label: 'Forgotten notes', onSelect: () => act(ops.listBotNotes({ forgotten: true }).then((list) => setForgotten(list.filter(({ state }) => state === 'FORGOTTEN'))), 'The notes could not be read.') },
      { id: 'bring', label: 'Bring notes from Claude or Codex', onSelect: () => act(ops.readBotImport().then((read) => (read.notes.length ? setFound(read) : notify('There are no new notes to bring.', 'info'))), 'The notes could not be read.') }
    ]} />;
  const add = <Button ref={back.at(NEW)} icon="plus" onPress={() => { setDone(undefined); setOpen(NEW); }}>Add note</Button>;
  const groups = noteGroups(notes, projects);
  const writes = open === NEW ? <OpenNote key={NEW} bot={bot} projects={projects} onSave={save} onClose={close} /> : null;
  return <>
    {notes.length || writes ? groups.map((group, index) => (
      <Section key={group.repositoryId ?? 'person'} title={group.title} steps={index === 0 ? <>{more}{add}</> : undefined}>
        <List reads label={group.title}>
          {index === 0 ? writes : null}
          {group.notes.map((note) => (open === note.id ? (
            <OpenNote key={note.id} note={note} bot={bot} projects={projects} onSave={save} onForget={() => forget(note)} onClose={close} />
          ) : (
            <Row key={note.id} ref={back.at(note.id, note.text)} whole name={note.text} note={done?.text === note.text ? <Text role="note" live>{done.words}</Text> : undefined} end={noteSort(note) === 'NOTICED' ? `${bot} picked this up` : undefined}
              onPress={() => { setDone(undefined); setOpen(note.id); }} />
          )))}
        </List>
      </Section>
    )) : <Empty action={<>{add}{more}</>}>Nothing here yet</Empty>}
    <Presence>{forgotten ? <Forgotten notes={forgotten} projects={projects} onClose={() => setForgotten(undefined)} onRestore={async (note) => { await ops.restoreBotNote({ id: note.id }); setForgotten(forgotten.filter(({ id }) => id !== note.id)); await refresh(); }} /> : null}</Presence>
    <Presence>{found ? <BringNotes found={found} projects={projects} chosen={found.notes.filter(({ chosen }) => chosen).map(({ id }) => id)} onClose={() => setFound(undefined)}
      onChoose={async (noteIds) => { await ops.bringBotNotes({ noteIds: [...noteIds] }); await refresh(); setFound(undefined); }} /> : null}</Presence>
  </>;
}

/** One note as it is changed: its words in a field on its own place, and under them where it comes from, where it counts and the way to drop it. */
function OpenNote({ note, bot, projects, onSave, onForget, onClose }: {
  note?: BotNote;
  bot: string;
  projects: ReadonlyArray<{ id: string; name: string }>;
  onSave(request: SaveBotNoteRequest): Promise<unknown>;
  onForget?(): Promise<unknown>;
  onClose(): void;
}) {
  const [text, setText] = useState(note?.text ?? '');
  const [exceptIn, setExceptIn] = useState<readonly string[]>(note?.exceptIn ?? []);
  /** Of a new note: the one project that it is about. */
  const [only, setOnly] = useState<string>();
  const step = useAction<'save' | 'forget'>();
  const noticed = note && noteSort(note) === 'NOTICED';
  const repositoryId = note ? note.repositoryId : only;
  const words = text.trim();
  const same = note && words === note.text && exceptIn.join() === (note.exceptIn ?? []).join() && !noticed;
  const save = () => {
    if (same) return onClose();
    if (words) void step.run(() => onSave({ ...(note ? { id: note.id } : {}), scope: repositoryId ? 'PROJECT' : 'PERSON', ...(repositoryId ? { repositoryId } : {}), text: words, ...(!repositoryId && exceptIn.length ? { exceptIn: [...exceptIn] } : {}) }), 'save');
    return undefined;
  };
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    if (event.key === 'Enter') { event.preventDefault(); save(); }
  };
  const project = projects.find(({ id }) => id === repositoryId)?.name;
  const where = repositoryId ? `Only ${project}` : countsWhere(exceptIn, projects);
  return (
    <Row name={null} field={<TextField label={note ? 'Note' : 'New note'} value={text} onChange={setText} starts maxLength={240} disabled={Boolean(step.running)} onKeyDown={keys} />}
      fieldEnd={<Button look="main" state={step.state('save')} disabled={!words} onPress={save}>{noticed ? 'Keep' : 'Save'}</Button>}>
      <Stack gap="lines">
        <Text role="note">
          {note ? <>{sourceLine(note.source, bot)}. </> : 'It counts '}
          {note && repositoryId ? null : <><Ended mark="."><Menu look="word" align="start" side="bottom" label="Where it counts" trigger={note ? where : `${where.charAt(0).toLowerCase()}${where.slice(1)}`} {...(note ? { closeOnSelect: false } : { selection: 'single' as const })} items={note
            ? projects.map(({ id, name }) => ({ id, label: name, pressed: !exceptIn.includes(id), onSelect: () => setExceptIn(exceptIn.includes(id) ? exceptIn.filter((other) => other !== id) : [...exceptIn, id]) }))
            : [{ id: 'all', label: 'Everywhere', pressed: !only, onSelect: () => setOnly(undefined) }, ...projects.map(({ id, name }) => ({ id, label: `Only ${name}`, pressed: only === id, onSelect: () => setOnly(id) }))]} /></Ended> </>}
          {onForget ? <Link disabled={Boolean(step.running)} onPress={() => void step.run(onForget, 'forget')}>Forget it</Link> : null}
        </Text>
        {step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'The note was not saved.')}</Text> : null}
      </Stack>
    </Row>
  );
}

/** Notes that nobody uses any more, each of which can come back. */
function Forgotten({ notes, projects, onRestore, onClose }: { notes: readonly BotNote[]; projects: ReadonlyArray<{ id: string; name: string }>; onRestore(note: BotNote): Promise<unknown>; onClose(): void }) {
  const step = useAction<string>();
  return (
    <Dialog title="Forgotten notes" width="form" close={null} step={step} onClose={onClose}>
      {notes.length ? <List label="Forgotten notes">{notes.map((note) => (
        <Row key={note.id} whole name={note.text} note={projects.find(({ id }) => id === note.repositoryId)?.name ?? 'About you'} steps={<Button label={`Restore: ${note.text}`} state={step.state(note.id)} onPress={() => void step.run(() => onRestore(note), note.id)}>Restore</Button>} />
      ))}</List> : <Empty>No forgotten notes</Empty>}
    </Dialog>
  );
}
