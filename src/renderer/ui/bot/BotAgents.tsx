import { Fragment, useState } from 'react';
import type { AgentChoice, BotPage, BotRule } from '../../../shared/bot';
import { EVERYTHING_ELSE, ruleSentence, type SentencePart } from '../../../shared/botAgents';
import { agentOf, whoWorks } from '../../../shared/agentWords';
import type { SaveBotRuleRequest } from '../../../shared/host/operations/bots';
import type { HostClient } from '../../api/hostClient';
import { otherAgentsModel } from '../../model/chat/chatAgents';
import { agentLeft, LEAVES, ruleKinds, rulesToRead } from '../../model/bot/botAgentsPage';
import type { NameSources } from '../../model/bot/botNames';
import { sourceLine } from '../../model/bot/botNotes';
import { Button } from '../../parts/Button';
import { Empty } from '../../parts/Empty';
import { Ended } from '../../parts/Link';
import { List } from '../../parts/List';
import { Menu, type MenuItem } from '../../parts/Menu';
import { Meter } from '../../parts/Meter';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Skeleton } from '../../parts/Skeleton';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import type { ChatAgents } from '../chat/chatHost';
import { useChatStep } from '../chat/useChatStep';
import { ModelMenu } from '../ModelMenu';
import { useOpenConnections } from '../useConnections';
import { useBotAgents } from './useBots';
import { useWayBack } from './useWayBack';
import { useMinute } from './useMinute';

/** Who does what, as sentences whose words are changed in place, and what is left of each agent's limit. */
export function BotAgents({ client, page, agents, names }: { client: HostClient; page: BotPage; agents: ChatAgents | undefined; names: NameSources }) {
  const { bot } = page;
  const { ops } = client;
  const { projects } = names;
  const act = useChatStep();
  const connect = useOpenConnections();
  const now = useMinute();
  const { value: facts, error } = useBotAgents(client);
  /** A kind of work gets a name of the person's own: for a new rule, or in place of the one that a rule has. */
  const [naming, setNaming] = useState<BotRule | 'new'>();
  const { rules, rest } = rulesToRead(page.rules);
  const usual: AgentChoice = choiceOf(agents?.usual ?? { runtimeId: agents?.runtimes[0]?.preflight.runtime.id ?? 'codex' });
  const save = (change: Partial<SaveBotRuleRequest> & Pick<SaveBotRuleRequest, 'kind'>, rule?: BotRule) => act(ops.saveBotRule({
    ...(rule ? { id: rule.id, use: rule.use, backup: rule.backup, ...(rule.botId ? { botId: rule.botId } : {}), ...(rule.repositoryIds ? { repositoryIds: rule.repositoryIds } : {}) } : { use: usual, backup: [] }), ...change
  }), 'The rule was not saved.');
  const remove = (rule: BotRule) => act(ops.removeBotRule({ id: rule.id }), 'The rule was not removed.');
  const kinds = ruleKinds(page.rules);
  const free = kinds.filter((kind) => !rules.some((rule) => rule.kind === kind && !rule.repositoryIds));
  const back = useWayBack();
  const name = (rule: BotRule | undefined, kind: string) => {
    back.leave(rule?.id ?? 'new');
    setNaming(undefined);
    if (kind.trim()) save({ kind: kind.trim() }, rule);
  };
  const who = (rule: BotRule | undefined) => (agents ? (
    <ModelMenu look="word" side="bottom" label="Agent" agents={agents} value={settingsOf(rule?.use ?? usual)}
      {...(rule === rest ? { none: `${bot.name} picks`, onNone: () => { if (rest) remove(rest); } } : {})}
      {...(rule ? {} : { value: { runtimeId: usual.agent } })}
      onChange={(choice, _model, effort) => {
        const use = choiceOf({ ...choice, reasoningEffort: effort });
        // Nobody takes over from themself.
        save({ kind: rule?.kind ?? EVERYTHING_ELSE, use, ...(rule ? { backup: rule.backup.filter(({ agent, model }) => agent !== use.agent || model !== use.model) } : {}) }, rule);
      }}
      {...(rule ? { onEffort: (effort: string) => save({ kind: rule.kind, use: { ...rule.use, effort } }, rule) } : {})} />
  ) : agentOf(rule?.use.agent ?? usual.agent));
  const takesOver = (rule: BotRule, at: number) => {
    const change = (next: AgentChoice) => save({ kind: rule.kind, backup: rule.backup.map((one, index) => (index === at ? next : one)) }, rule);
    const second = rule.backup[at]!;
    return agents ? <ModelMenu look="word" side="bottom" label="Second agent" agents={agents} value={settingsOf(second)}
      onChange={(choice, _model, effort) => change(choiceOf({ ...choice, reasoningEffort: effort }))} onEffort={(effort) => change({ ...second, effort })} /> : whoWorks(second);
  };
  /** Another agent that can take the work, for who has only one there. */
  const second = (rule: BotRule) => agents && otherAgentsModel(agents, rule.use.agent);
  const more = (rule: BotRule): MenuItem[] => [
    ...(rule.backup.length ? [{ id: 'alone', label: 'Without a second agent', onSelect: () => save({ kind: rule.kind, backup: [] }, rule) }]
      : second(rule) ? [{ id: 'second', label: 'Add a second agent', onSelect: () => save({ kind: rule.kind, backup: [choiceOf(second(rule)!)] }, rule) }] : []),
    ...(projects.length > 1 || rule.repositoryIds ? [{ id: 'projects', label: 'Counts in', items: [
      { id: 'all', label: 'All your projects', pressed: !rule.repositoryIds, onSelect: () => { const { repositoryIds: _only, ...all } = rule; save({ kind: rule.kind }, all); } },
      ...projectItems(rule)
    ] }] : []),
    { id: 'remove', label: 'Remove', separated: true, onSelect: () => remove(rule) }
  ];
  const projectItems = (rule: BotRule): MenuItem[] => projects.map(({ id, name: project }) => ({
    id, label: project, pressed: rule.repositoryIds?.includes(id) ?? false, onSelect: () => {
      const next = rule.repositoryIds?.includes(id) ? rule.repositoryIds.filter((other) => other !== id) : [...rule.repositoryIds ?? [], id];
      const { repositoryIds: _before, ...all } = rule;
      save({ kind: rule.kind, ...(next.length ? { repositoryIds: next } : {}) }, all);
    }
  }));
  const kindItems = (rule: BotRule): MenuItem[] => [
    ...kinds.map((kind) => ({ id: kind, label: kind, pressed: rule.kind === kind, onSelect: () => save({ kind }, rule) })), { id: 'other', label: 'Another kind…', separated: true, onSelect: () => setNaming(rule) }
  ];
  const words = (rule: BotRule) => ruleSentence(rule, { project: (id) => projects.find((project) => project.id === id)?.name ?? 'a project that is gone', agent: whoWorks });
  /** Who does it and who takes over, each changed in its place. A mark stands with the name before it, so no line begins with one. */
  const agentPart = (rule: BotRule, part: SentencePart, index: number, all: readonly SentencePart[]) => {
    const marked = (text: string | undefined) => /^[.,]/u.test(text ?? '');
    if (!part.changes) return marked(part.text) ? part.text.slice(1) : part.text;
    const name = part.changes === 'BACKUP' ? takesOver(rule, part.index!) : who(rule);
    const next = all[index + 1]?.text;
    return marked(next) ? <Ended key={index} mark={next![0] as '.' | ','}>{name}</Ended> : <Fragment key={index}>{name}</Fragment>;
  };
  const nameField = (rule?: BotRule) => <KindField key={rule?.id ?? 'new'} first={rule && !kinds.includes(rule.kind) ? rule.kind : ''} onDone={(kind) => name(rule, kind)} />;
  return <>
    <Section title="Who does what" steps={<Menu look="step" side="bottom" label="Add rule" trigger="Add rule" icon="plus" items={[
      ...free.map((kind) => ({ id: kind, label: kind, onSelect: () => save({ kind }) })), { id: 'other', label: 'Another kind…', separated: free.length > 0, onSelect: () => setNaming('new') }
    ]} />}>
      <List reads label="Who does what">
        {rules.map((rule) => (naming === rule ? nameField(rule) : (
          <Row key={rule.id} ref={back.at(rule.id)} whole name={<Text role="read" tone="soft">{words(rule).map((part, index, all) => (
            part.changes === 'KIND' ? <Menu key={index} look="word" align="start" side="bottom" selection="single" label="Kind of work" trigger={part.text} items={kindItems(rule)} />
              : part.changes === 'PROJECTS' ? <Menu key={index} look="word" align="start" side="bottom" closeOnSelect={false} label="Projects" trigger={part.text} items={projectItems(rule)} />
                : agentPart(rule, part, index, all)
          ))}</Text>} steps={<Menu label={`Steps for the rule about ${rule.kind}`} side="bottom" items={more(rule)} note={sourceLine(rule.source, bot.name)} />} />
        )))}
        {naming === 'new' ? nameField() : null}
        <Row ref={back.at('new')} whole name={<Text role="read" tone="soft">For everything else {rest ? words(rest).map((part, index, all) => (index < all.findIndex(({ changes }) => changes === 'AGENT') ? null : agentPart(rest, part, index, all))) : <><Ended mark=",">{who(undefined)}</Ended> and says why.</>}</Text>} />
      </List>
    </Section>
    <Section title="Your agents">
      {facts ? <List reads label="Your agents">{facts.map((agent) => {
        const left = agentLeft(agent, now);
        return <Row key={agent.agent} name={agent.name} end={left ? <>{left.percent === undefined ? null : <Meter label={`Left of the limit of ${agent.name}`} percent={left.percent} />}<Text role="note">{left.words}</Text></> : undefined}
          steps={!left && connect ? <Button label={`Sign in to ${agent.name}`} onPress={() => connect(agent.agent)}>Sign in</Button> : undefined} />;
      })}</List> : error ? <Empty live>{error}</Empty> : <Skeleton />}
      <Text role="note">{bot.name} always leaves <Menu look="word" align="start" side="bottom" selection="single" label="How much stays for you" trigger={`${bot.leaves}%`}
        items={[...new Set([...LEAVES, bot.leaves])].sort((left, right) => left - right).map((percent) => ({ id: String(percent), label: `${percent}%`, pressed: percent === bot.leaves, onSelect: () => act(ops.updateBot({ botId: bot.id, leaves: percent }), 'It was not saved.') }))} /> of each limit for you.</Text>
    </Section>
  </>;
}

/** The name of a kind of work that the app does not know. */
function KindField({ first, onDone }: { first: string; onDone(kind: string): void }) {
  const [kind, setKind] = useState(first);
  return <Row name={null} fieldEnd={<Button look="main" disabled={!kind.trim()} onPress={() => onDone(kind)}>Add</Button>} field={(
    <TextField label="Kind of work" value={kind} onChange={setKind} starts maxLength={40} placeholder="Migrations" onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      onDone(event.key === 'Enter' ? kind : '');
    }} />
  )} />;
}

function choiceOf({ runtimeId, model, modelProvider, reasoningEffort }: { runtimeId: string; model?: string | undefined; modelProvider?: string | undefined; reasoningEffort?: string | undefined }): AgentChoice {
  return { agent: runtimeId, ...(model ? { model } : {}), ...(model && modelProvider ? { modelProvider } : {}), ...(reasoningEffort ? { effort: reasoningEffort } : {}) };
}

const settingsOf = ({ agent, model, modelProvider, effort }: AgentChoice) => ({ runtimeId: agent, ...(model ? { model } : {}), ...(modelProvider ? { modelProvider } : {}), ...(effort ? { reasoningEffort: effort } : {}) });
