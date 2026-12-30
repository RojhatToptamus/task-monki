import { useEffect, useEffectEvent, useState } from 'react';
import type { BotSummary, CharacterId } from '../../../shared/bot';
import { BOT_TEMPLATES, botTemplate, freeCharacter, freeName, nameFrom, type Rhythm } from '../../../shared/botTemplates';
import { isWorkRepository, type Repository } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import { failureMessage } from '../../model/failureMessage';
import { listNames } from '../../model/formatting';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Sits, type CharacterKind } from '../../parts/Character';
import { Columns } from '../../parts/Columns';
import { Composer } from '../../parts/Composer';
import { Line } from '../../parts/Line';
import { Ended, Link } from '../../parts/Link';
import { Menu } from '../../parts/Menu';
import { Presence } from '../../parts/presence';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';
import { useWindowWidth } from '../chat/listFrame';
import { useHostTask } from '../useHostTask';
import { LookDialog } from './LookDialog';
import { useBotPage } from './useBots';

/** The purpose is in the person's own words. */
const OWN = 'own';

/** What the person wrote and changed on the page of a new bot, for as long as the window is open: Back leads to it as they left it. */
interface Draft { sentence: string; purpose: Record<string, string>; name: Record<string, string>; look: Record<string, CharacterId>; projects: Record<string, readonly string[] | 'ALL'>; every: Record<string, Rhythm>; most: Record<string, number> }
const EMPTY: Draft = { sentence: '', purpose: {}, name: {}, look: {}, projects: {}, every: {}, most: {} };
let kept = EMPTY;

/**
 * Another bot: one question, answered in a sentence or with one of four purposes, and then that purpose as the bot gets it, to read and to change before it begins.
 * `step`: the template that was chosen, or the person's own words; without one it asks.
 */
export function NewBot({ client, step, bots, repositories, onStep, onMade }: {
  client: HostClient;
  step: string | undefined;
  bots: readonly BotSummary[];
  /** The one that the person used last stands first. */
  repositories: readonly Repository[];
  onStep(step: string | undefined): void;
  onMade(taskId: string): void;
}) {
  const small = useWindowWidth() < 1_000;
  const [draft, setDraft] = useState(kept);
  const change = (next: Partial<Draft>) => { kept = { ...kept, ...next }; setDraft(kept); };
  const projects = repositories.filter((repository) => repository.status === 'AVAILABLE' && isWorkRepository(repository) && !repository.noProject);
  if (step === undefined) {
    const { sentence } = draft;
    const go = () => { if (sentence.trim()) { change({ purpose: { ...draft.purpose, [OWN]: sentence.trim() } }); onStep(OWN); } };
    return <>
      <Section title="What should it do?" steps={sentence.trim() ? <Button look="main" onPress={go}>Continue</Button> : undefined}>
        <TextField label="What should it do?" value={sentence} onChange={(words) => change({ sentence: words })} lines={2} reads starts maxLength={1_000} placeholder="Read new issues in parser every morning and tell me which ones are real."
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); go(); } }} />
      </Section>
      <Section title="Or start from one of these">
        {[BOT_TEMPLATES.slice(0, 2), BOT_TEMPLATES.slice(2)].map((pair) => <Columns key={pair[0]!.id}>{pair.map((template) => (
          <Sits key={template.id} id={perchOf(template.id)} still kind={template.character} body={small ? 56 : 72} state="here" label={template.label}>
            <Card title={template.label} label={template.label} note={template.line} onOpen={() => onStep(template.id)} />
          </Sits>
        ))}</Columns>)}
      </Section>
    </>;
  }
  return <Purpose key={step} client={client} step={step} bots={bots} projects={projects} draft={draft} change={change} onMade={(taskId) => { kept = EMPTY; onMade(taskId); }} />;
}

const perchOf = (step: string) => `new ${step}`;

const RHYTHMS: Record<Rhythm, string> = { DAY: 'every day', WORKDAY: 'every workday', WEEK: 'every Monday' };

/** The purpose that the bot gets, word by word, and in one sentence all that comes with it. */
function Purpose({ client, step, bots, projects, draft, change, onMade }: {
  client: HostClient;
  step: string;
  bots: readonly BotSummary[];
  projects: readonly Repository[];
  draft: Draft;
  change(next: Partial<Draft>): void;
  onMade(taskId: string): void;
}) {
  const small = useWindowWidth() < 1_000;
  const template = botTemplate(step);
  const names = bots.map(({ name }) => name);
  const purpose = draft.purpose[step] ?? template?.purpose ?? '';
  const name = draft.name[step] ?? (template ? freeName(template.name, names) : nameFrom(purpose, names));
  const look = draft.look[step] ?? template?.character ?? freeCharacter(bots.map(({ character }) => character));
  const hosted = template?.projects === 'HOSTED';
  // Its work comes from there.
  const able = hosted ? projects.filter(({ remotes }) => remotes.length) : projects;
  const chosen = draft.projects[step] ?? (template?.projects === 'ALL' ? 'ALL' : able.slice(0, 1).map(({ id }) => id));
  const ids = chosen === 'ALL' ? able.map(({ id }) => id) : chosen.filter((id) => able.some((project) => project.id === id));
  const where = chosen === 'ALL' ? 'all projects' : ids.length ? listNames(able.filter(({ id }) => ids.includes(id)).map((project) => project.name)) : 'no project yet';
  const every = draft.every[step] ?? template?.looks.every;
  const most = draft.most[step] ?? template?.openAtMost;
  // Only one that starts work by itself says when it waits.
  const waits = template?.id === 'factory';
  const [renames, setRenames] = useState(false);
  const adding = useAction();
  const [made, setMade] = useState<string>();
  const held = !purpose.trim() ? 'It needs a purpose' : !able.length && hosted ? 'It needs a project with a Git host' : undefined;
  const put = <K extends 'name' | 'look' | 'projects' | 'every' | 'most'>(key: K, value: Draft[K][string]) => change({ [key]: { ...draft[key], [step]: value } });
  const add = () => adding.run(async () => {
    const { botId } = await client.ops.createBot({
      name, character: look, purpose: purpose.trim(), ...(template ? { template: template.id } : {}), ...(chosen === 'ALL' || !ids.length ? {} : { repositoryIds: [...ids] }),
      ...(template && every ? { every } : {}), ...(template && most !== undefined ? { openAtMost: most } : {})
    });
    setMade(botId);
  });
  // Its page is read here, so it stands there with the next frame and the character goes over.
  const page = useBotPage(made ? client : undefined, made).value;
  const talk = useHostTask(client, page?.page.bot.taskId);
  const ready = page && (talk.content || talk.error) && bots.some(({ id }) => id === made) ? page.page.bot.taskId : undefined;
  const go = useEffectEvent(onMade);
  useEffect(() => { if (ready) go(ready); }, [ready]);
  return (
    <Stack>
      <Sits id={made ?? perchOf(step)} kind={look === 'none' ? undefined : look as CharacterKind} body={small ? 64 : 104} state="here" label={name}>
        <Composer><TextField label="Purpose" value={purpose} onChange={(words) => change({ purpose: { ...draft.purpose, [step]: words } })} lines={3} maxLength={1_000} disabled={Boolean(adding.running)} /></Composer>
      </Sits>
      <Text role="read" tone="quiet">
        It’s called <Ended mark=","><Link word onPress={() => setRenames(true)}>{name}</Link></Ended> works in <Ended mark={every ? ',' : '.'}><Menu look="word" align="start" side="bottom" closeOnSelect={false} label="Projects" trigger={where} items={[
          ...(hosted ? [] : [{ id: 'all', label: 'All projects', pressed: chosen === 'ALL', onSelect: () => put('projects', chosen === 'ALL' ? able.slice(0, 1).map(({ id }) => id) : 'ALL') }]),
          ...able.map((project, index) => ({ id: project.id, label: project.name, pressed: chosen !== 'ALL' && ids.includes(project.id), separated: index === 0 && !hosted, onSelect: () => {
            const next = chosen === 'ALL' ? [project.id] : ids.includes(project.id) ? ids.filter((id) => id !== project.id) : [...ids, project.id];
            if (next.length) put('projects', next);
          } }))
        ]} /></Ended>{every ? <>{waits ? ' looks ' : ' and looks '}<Ended mark={waits ? ',' : '.'}><Menu look="word" align="start" side="bottom" selection="single" label="When it looks" trigger={RHYTHMS[every]} items={(Object.keys(RHYTHMS) as Rhythm[]).map((rhythm) => ({ id: rhythm, label: RHYTHMS[rhythm], pressed: rhythm === every, onSelect: () => put('every', rhythm) }))} /></Ended></> : null}
        {waits ? <> and waits while <Menu look="word" align="start" side="bottom" selection="single" label="How many can be open" trigger={String(most)} items={[1, 2, 3, 5, 8].map((count) => ({ id: String(count), label: String(count), pressed: count === most, onSelect: () => put('most', count) }))} /> are open for you.</> : null}
        {template?.goal ? ` Its goal is that ${template.goal.title.charAt(0).toLowerCase()}${template.goal.title.slice(1)}.` : ''}{template?.reviewEffort ? ` It reviews at ${template.reviewEffort} effort.` : ''}
      </Text>
      <Line><Button look="main" held={held} state={adding.state()} busy={`Adding ${name}…`} onPress={() => void add()}>{`Add ${name}`}</Button></Line>
      {adding.error ? <Text tone="failed" live="now">{failureMessage(adding.error, 'The bot was not added.')}</Text> : null}
      <Presence>{renames ? <LookDialog name={name} character={look} taken={names} onClose={() => setRenames(false)} onSave={(next) => { change({ name: { ...draft.name, [step]: next.name }, look: { ...draft.look, [step]: next.character } }); setRenames(false); }} /> : null}</Presence>
    </Stack>
  );
}
