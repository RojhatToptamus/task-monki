import { useState } from 'react';
import type { Bot, BotGoal, Measure } from '../../../shared/bot';
import type { HostClient } from '../../api/hostClient';
import { MEASURES, targetIn } from '../../model/bot/botGoals';
import { Button } from '../../parts/Button';
import { Columns } from '../../parts/Columns';
import { Dialog } from '../../parts/Dialog';
import { Field } from '../../parts/Field';
import { Segmented } from '../../parts/Segmented';
import { Select } from '../../parts/Select';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';

type Kind = keyof typeof MEASURES;
const KINDS = Object.keys(MEASURES) as Kind[];

/** What each way of telling looks at, beside its target. */
const LOOKS_AT: Partial<Record<Kind, { label: string; placeholder: string; first: string; optional?: true; of(measure: Measure): string | undefined }>> = {
  PAGE: { label: 'Page', placeholder: '/', first: '/', of: (measure) => (measure.kind === 'PAGE' ? measure.path : undefined) },
  COUNT: { label: 'Words', placeholder: 'any', first: '', of: (measure) => (measure.kind === 'COUNT' ? measure.words : undefined) },
  ISSUES: { label: 'Label', placeholder: 'All issues', first: '', optional: true, of: (measure) => (measure.kind === 'ISSUES' ? measure.label : undefined) }
};

/** A sentence that has to be true, how somebody can tell, and what the bot does if it is not. */
export function GoalDialog({ client, bot, projects, goal, onSaved, onClose }: {
  client: HostClient;
  bot: Bot;
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** The one that is changed. */
  goal?: BotGoal;
  onSaved(goal: BotGoal): void;
  onClose(): void;
}) {
  const own = bot.repositoryIds ? projects.filter(({ id }) => bot.repositoryIds!.includes(id)) : projects;
  const [sentence, setSentence] = useState(goal?.good ?? '');
  const [project, setProject] = useState(goal?.repositoryId ?? own[0]?.id ?? '');
  const [kind, setKind] = useState<Kind>(goal?.measure?.kind ?? 'NONE');
  const [about, setAbout] = useState(() => (goal?.measure && LOOKS_AT[goal.measure.kind]?.of(goal.measure)) ?? '');
  const [target, setTarget] = useState(goal?.target ? String(goal.target.value) : undefined);
  const [then, setThen] = useState<BotGoal['then']>(goal?.then ?? 'PROPOSE');
  const saving = useAction();
  const busy = Boolean(saving.running);
  const { is, target: asks } = MEASURES[kind];
  const looksAt = LOOKS_AT[kind];
  const wanted = target ?? String(targetIn(sentence, kind) ?? asks?.first ?? '');
  const value = Number(wanted.replace(',', '.'));
  const whole = Boolean(sentence.trim() && project && (!looksAt || looksAt.optional || about.trim()) && (!asks || (wanted.trim() && value >= 0)));
  const choose = (next: Kind) => {
    setKind(next);
    setAbout(LOOKS_AT[next]?.first ?? '');
    setTarget(undefined);
  };
  const save = () => {
    if (whole) void saving.run(async () => onSaved(await client.ops.saveBotGoal({
      ...(goal ? { id: goal.id } : {}), botId: bot.id, title: titleOf(sentence), good: sentence.trim(), repositoryId: project, looks: goal?.looks ?? 'CHANGES', then, ends: goal?.ends ?? false,
      ...(kind === 'NONE' ? {} : { measure: measureOf(kind, about.trim(), goal?.measure), target: { is: is!, value } })
    })));
  };
  return (
    <Dialog title={goal ? 'Edit goal' : 'New goal'} step={saving} onClose={onClose} onSubmit={save} action={<Button look="main" submits state={saving.state()} busy="Saving…" disabled={!whole}>{goal ? 'Save' : 'Add goal'}</Button>}>
      <Field label="What should be true?"><TextField value={sentence} onChange={setSentence} lines={1} starts disabled={busy} placeholder="The landing page opens in under a second." maxLength={1_000} /></Field>
      <Field label="Project"><Select label="Project" fills finds value={project} onChange={setProject} disabled={busy} options={own.map(({ id, name }) => ({ value: id, label: name }))} /></Field>
      <Field label="How to tell"><Select<Kind> label="How to tell" fills value={kind} onChange={choose} disabled={busy} options={KINDS.map((option) => ({ value: option, label: option === 'NONE' ? `${bot.name} reads and decides` : option === 'MERGED' ? `How many of ${bot.name}’s pull requests you merge` : MEASURES[option].label }))} /></Field>
      {asks ? <Columns>
        {looksAt ? <Field label={looksAt.label}><TextField value={about} onChange={setAbout} disabled={busy} placeholder={looksAt.placeholder} code={kind === 'PAGE'} spellCheck={false} /></Field> : null}
        <Field label={asks.label}><TextField value={wanted} onChange={setTarget} disabled={busy} inputMode="decimal" /></Field>
      </Columns> : null}
      <Field label="If it slips" group><Segmented fills label="If it slips" value={then} onChange={setThen} disabled={busy} options={[{ value: 'PROPOSE', label: 'Suggest a task' }, { value: 'START', label: 'Start a task' }]} /></Field>
    </Dialog>
  );
}

/** The sentence as the name of the goal: its first one, without the point at its end. */
function titleOf(sentence: string): string {
  const [first] = sentence.trim().split(/(?<=[.!?])\s|\n/u);
  return first!.replace(/\.$/u, '').slice(0, 100).trim();
}

function measureOf(kind: Measure['kind'], about: string, before: Measure | undefined): Measure {
  switch (kind) {
    case 'PAGE': return { kind, path: about.startsWith('/') ? about : `/${about}` };
    case 'COUNT': return { kind, words: about, ...(before?.kind === 'COUNT' && before.in ? { in: before.in } : {}) };
    case 'ISSUES': return { kind, ...(about ? { label: about } : {}) };
    case 'MAIN': case 'MERGED': return { kind };
  }
}
