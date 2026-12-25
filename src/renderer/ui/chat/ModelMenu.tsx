import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import {
  effortWords, findModel, modelGroups, modelWords, RECENT_MODELS, SHORT_MODEL_LIST, withModel,
  type AgentCatalog, type ModelGroup, type ModelRow
} from '../../model/chat/chatAgents';
import { usePresence } from '../presence';
import type { ChatAgents } from './chatHost';
import { recentModels, rememberModel } from './recentModels';

/**
 * The agent, its model and its effort in one control. A short list needs no search box: typing
 * filters it. A longer one gets the box and the models used last on top.
 */
export function ModelMenu({ agents, settings, onChange, open, onOpenChange, withEffort = true, disabled = false, fills, work }: {
  agents: ChatAgents;
  settings: AgentExecutionSettings & { runtimeId: string };
  onChange(settings: AgentExecutionSettings): void;
  open: boolean;
  onOpenChange(open: boolean): void;
  withEffort?: boolean;
  disabled?: boolean;
  /** How much of the model's context the chat fills, in percent. */
  fills?: number;
  /** What the agent is for, where not every agent can do it. */
  work?: 'PREVIEW_AGENT';
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const presence = usePresence(open);
  const words = modelWords(agents, settings);
  const effort = withEffort ? effortWords(settings.reasoningEffort) : undefined;
  const close = (focus: boolean) => {
    onOpenChange(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  };
  return (
    <span className="tm-chat-pick">
      <button ref={trigger} type="button" className="tm-chat-tool" aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
        aria-label={`Model: ${words.spoken}${effort ? `, effort ${effort}` : ''}`} onClick={() => (open ? close(true) : onOpenChange(true))}>
        <span className="tm-chat-tool__words">{words.shown}</span>
        {effort ? <span className="tm-chat-tool__more">{effort}</span> : null}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {presence.mounted ? (
        <ModelList {...presence.props} agents={agents} settings={settings} withEffort={withEffort} fills={fills} work={work} trigger={trigger}
          onChange={(next) => {
            rememberModel({ runtimeId: next.runtimeId!, model: next.model!, ...(next.modelProvider ? { modelProvider: next.modelProvider } : {}) });
            onChange(next);
          }} onClose={close} />
      ) : null}
    </span>
  );
}

function ModelList({ agents, settings, withEffort, fills, work, trigger, onChange, onClose, ...presence }: {
  agents: ChatAgents;
  settings: AgentExecutionSettings & { runtimeId: string };
  withEffort: boolean;
  fills?: number;
  work?: 'PREVIEW_AGENT';
  trigger: React.RefObject<HTMLButtonElement | null>;
  onChange(settings: AgentExecutionSettings): void;
  onClose(focus: boolean): void;
} & ReturnType<typeof usePresence>['props']) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string>();
  const [reading, setReading] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const listId = useId();
  const catalog: AgentCatalog = agents;
  const groups = withRecent(modelGroups(catalog, query, work), query);
  const rows = groups.flatMap((group) => group.rows.map((row) => `${group.key}|${row.key}`));
  const long = modelGroups(catalog, '', work).reduce((count, group) => count + group.rows.length, 0) > SHORT_MODEL_LIST;
  // A choice stored without its provider is still that model.
  const chosen = (item: ModelRow) => item.runtimeId === settings.runtimeId && item.model === settings.model && (!settings.modelProvider || !item.modelProvider || item.modelProvider === settings.modelProvider);
  const current = groups.flatMap((group) => group.rows.filter(chosen).map((item) => `${group.key}|${item.key}`))[0];
  const at = active && rows.includes(active) ? active : query ? rows[0] : current ?? rows[0];
  const row = (id: string | undefined) => groups.flatMap((group) => group.rows.map((item) => [`${group.key}|${item.key}`, item] as const)).find(([key]) => key === id)?.[1];

  useEffect(() => { find.current?.focus({ preventScroll: true }); }, []);
  // The chosen agent's models are read as the menu opens, where it lists them only on request.
  const unread = groups.some((group) => group.runtimeId === settings.runtimeId && group.unread);
  const discover = useEffectEvent(() => {
    if (!unread || !agents.discover) return;
    setReading(settings.runtimeId);
    void agents.discover(settings.runtimeId).catch(() => undefined).finally(() => setReading(undefined));
  });
  useEffect(() => { discover(); }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !trigger.current?.contains(target)) onClose(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [onClose, trigger]);
  useLayoutEffect(() => {
    root.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const choose = (item: ModelRow | undefined) => {
    if (!item) return;
    onChange(withModel(catalog, settings, item));
    onClose(true);
  };
  const efforts = findModel(catalog, settings)?.supportedReasoningEfforts ?? [];
  return (
    <div ref={root} {...presence} className="tm-chat-menu tm-chat-menu--model" role="dialog" aria-label="Model"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose(true);
        }
      }}>
      <input ref={find} className={long || query ? 'tm-chat-menu__find' : 'tm-chat-menu__find tm-visually-hidden'} placeholder="Find a model" aria-label="Find a model"
        role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={at ? optionId(listId, at) : undefined} autoComplete="off" spellCheck={false}
        value={query} onChange={(event) => { setQuery(event.target.value); setActive(undefined); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const index = rows.indexOf(at ?? '');
            setActive(rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            choose(row(at));
          }
        }} />
      <div id={listId} className="tm-chat-menu__list" role="listbox" aria-label="Models">
        {groups.map((group) => (
          <div key={group.key} role="group" aria-label={group.name}>
            <p className="tm-chat-menu__group" role="presentation">
              <span>{group.name}</span>
              {group.note ? <span className="tm-chat-menu__note" title={group.note}>{group.note}</span> : null}
            </p>
            {group.rows.map((item) => {
              const id = `${group.key}|${item.key}`;
              const selected = chosen(item);
              return (
                <button key={id} id={optionId(listId, id)} type="button" role="option" tabIndex={-1} className="tm-chat-option" aria-selected={selected} data-active={id === at}
                  onPointerMove={() => setActive(id)} onClick={() => choose(item)}>
                  <span className="tm-chat-option__words">{item.label}</span>
                  {selected ? <Check size={13} aria-hidden="true" /> : null}
                </button>
              );
            })}
            {group.unread && agents.discover && !query ? (
              <button type="button" className="tm-chat-option tm-chat-option--more" disabled={reading === group.runtimeId} onClick={() => {
                setReading(group.runtimeId);
                void agents.discover!(group.runtimeId).catch(() => undefined).finally(() => setReading(undefined));
              }}>{reading === group.runtimeId ? 'Reading its models…' : 'Show its models'}</button>
            ) : null}
          </div>
        ))}
        {rows.length === 0 && query ? <p className="tm-chat-menu__none">Nothing found</p> : null}
      </div>
      {withEffort && efforts.length > 1 ? (
        <EffortChoice efforts={efforts} value={settings.reasoningEffort} onChange={(reasoningEffort) => onChange({ ...settings, reasoningEffort })} />
      ) : null}
      {fills !== undefined ? <p className="tm-chat-menu__fills">This chat fills {fills}% of the model’s context</p> : null}
    </div>
  );
}

function optionId(listId: string, id: string): string {
  return `${listId}-${id.replace(/[^\w-]/gu, '_')}`;
}

function withRecent(groups: ModelGroup[], query: string): ModelGroup[] {
  const total = groups.reduce((count, group) => count + group.rows.length, 0);
  if (query || total <= SHORT_MODEL_LIST) return groups;
  const all = groups.flatMap((group) => group.rows.map((row) => ({ row, group })));
  const recent = recentModels().flatMap((choice) => {
    const found = all.find(({ row }) => row.runtimeId === choice.runtimeId && row.model === choice.model && (!choice.modelProvider || row.modelProvider === choice.modelProvider));
    return found ? [{ ...found.row, label: `${found.row.label} in ${found.group.name.split(',')[0]}` }] : [];
  }).slice(0, RECENT_MODELS);
  return recent.length ? [{ key: 'recent', name: 'Recent', runtimeId: '', rows: recent }, ...groups] : groups;
}

function EffortChoice({ efforts, value, onChange }: { efforts: readonly string[]; value?: string; onChange(value: string): void }) {
  return (
    <div className="tm-chat-effort" role="radiogroup" aria-label="Effort" onKeyDown={(event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll('button')];
      const next = buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + step + buttons.length) % buttons.length];
      next?.focus();
      next?.click();
    }}>
      <span aria-hidden="true">Effort</span>
      {efforts.map((effort) => (
        <button key={effort} type="button" role="radio" aria-checked={effort === value} tabIndex={effort === value || (!value && effort === efforts[0]) ? 0 : -1} onClick={() => onChange(effort)}>
          {effortWords(effort)}
        </button>
      ))}
    </div>
  );
}
