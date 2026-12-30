import { memo, useEffect, useRef, useState } from 'react';
import type { BotSummary, BotWorkRow, Presence } from '../../../shared/bot';
import { stoppedOf } from '../../../shared/botWork';
import type { BotSection, WorkLine } from '../../model/bot/botList';
import { Character } from '../../parts/Character';
import { IconButton } from '../../parts/IconButton';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Menu, type MenuItem } from '../../parts/Menu';
import { piece } from '../../parts/piece';
import { Row } from '../../parts/Row';
import { SideGroup, SideLead } from '../../parts/SideList';
import { State } from '../../parts/State';
import { Text } from '../../parts/Text';
import type { ChatAgents } from '../chat/chatHost';

export interface BotRowEvents {
  open(taskId: string): void;
  /** Shows or folds a part of the list. */
  turn(what: 'shown' | 'folded', key: string): void;
  /** What can be done with a led task from its row. */
  items(bot: BotSummary, row: BotWorkRow, models: RowModels): { items: MenuItem[]; note: string };
  /** The menu of a row opens: what its agent has not named yet is read. */
  opened(row: BotWorkRow): void;
  /** Lets the stopped tasks of a bot go on. */
  goOn(bot: BotSummary): void;
  menu(open: boolean): void;
}

/** What the menus of the rows offer of the agents. An open menu follows it. */
export interface RowModels {
  agents: ChatAgents | undefined;
  /** The agent whose models are being read. */
  reading: string | undefined;
}

/** Each bot with what it does now, over the person's own chats. */
export const BotRows = memo(function BotRows({ sections, open, stop, shown, models, events }: {
  sections: readonly BotSection[];
  open: string | undefined;
  /** Where the Tab key comes to the list. */
  stop: string | undefined;
  shown: ReadonlySet<string>;
  models: RowModels;
  events: BotRowEvents;
}) {
  // Those that were there as the list came are no news.
  const known = useRef<ReadonlySet<string>>(undefined);
  const ids = sections.flatMap(({ lines }) => lines.map(({ row }) => row.taskId));
  const before = known.current;
  useEffect(() => { known.current = new Set(ids); });
  return sections.map((section) => {
    const { bot, words, strong, lines, more, done } = section;
    const several = sections.length > 1;
    // Its open chat offers the same, and what goes on comes before it.
    const stopped = stoppedOf(bot.work).length > 0 && !strong && bot.work.now.every(({ idle }) => idle);
    const folded = several && !lines.length && !done.length && Object.values(bot.work).some((rows) => rows.length);
    const press = (id: string) => ({ and: { ...piece('list-row'), 'data-row': id }, press: { tabIndex: stop === id ? 0 : -1, 'aria-current': open === id ? 'page' as const : undefined } });
    const doneKey = `done:${bot.id}`;
    const quiet = (key: string) => ({ and: { ...piece('list-row'), 'data-row': key }, press: { tabIndex: -1 } });
    return (
      <SideLead key={bot.id} label={bot.name}>
        <List>
          <Row name={bot.name} sign={<BotFace bot={bot} state={section.presence} />} current={open === bot.taskId} label={`${bot.name}. ${words}`} {...press(bot.taskId)}
            end={bot.unread && open !== bot.taskId ? 'New' : null}
            steps={<>
              {stopped && open !== bot.taskId ? <Text role="note"><Link onPress={() => events.goOn(bot)}>Continue</Link></Text> : null}
              {several && (folded || lines.length || done.length) ? <IconButton icon={folded ? 'chevron-right' : 'chevron-down'} label={`${folded ? 'Show' : 'Hide'} the work of ${bot.name}`} opens={!folded} onPress={() => events.turn('folded', bot.id)} /> : null}
            </>}
            onPress={() => events.open(bot.taskId)} />
          {lines.map((line) => <Work key={line.row.taskId} bot={bot} line={line} open={open === line.row.taskId} arrives={Boolean(before && !before.has(line.row.taskId))} press={press(line.row.taskId)} shown={shown} models={models} events={events} />)}
          {more ? <Row quiet {...quiet(`more:${bot.id}`)} name={`${more} more`} onPress={() => events.turn('shown', `more:${bot.id}`)} /> : null}
        </List>
        {done.length ? <SideGroup name="Done today" count={done.length} open={shown.has(doneKey)} onOpen={() => events.turn('shown', doneKey)}><List>{done.map((row) => (
          <Work key={row.taskId} bot={bot} line={{ row, words: row.stage === 'MERGED' ? 'Merged' : 'Done', word: row.stage === 'MERGED' ? 'Merged' : 'Done', then: [] }} open={open === row.taskId} press={press(row.taskId)} shown={shown} models={models} events={events} />
        ))}</List></SideGroup> : null}
      </SideLead>
    );
  });
});

/** The bot in its own row, or the first letter of its name where the person wants no character. It works in its chat: here it is, and the words say the rest. */
function BotFace({ bot, state }: { bot: BotSummary; state: Presence }) {
  if (bot.character === 'none') return <Text>{[...bot.name][0]!.toUpperCase()}</Text>;
  return <Character kind={bot.character} body={32} state={state} />;
}

function Work({ bot, line, open, arrives = false, press, shown, models, events }: {
  bot: BotSummary;
  line: WorkLine;
  open: boolean;
  arrives?: boolean;
  press: Pick<Parameters<typeof Row>[0], 'and' | 'press'>;
  shown: ReadonlySet<string>;
  models: RowModels;
  events: BotRowEvents;
}) {
  const [near, setNear] = useState(false);
  const [fresh] = useState(arrives);
  const [menu, setMenu] = useState(false);
  const { row, words, word, note, sign, then } = line;
  const thenKey = `then:${row.taskId}`;
  const can = near || menu ? events.items(bot, row, models) : undefined;
  const what = can?.items.length ? can : undefined;
  return <>
    <Row {...press} arrives={fresh} current={open} quiet={!sign} name={row.title} label={`${row.title}. ${line.waits && sign !== 'failed' ? 'Needs you: ' : ''}${words}`} needs={sign}
      note={note ? <Text role="note" lines={2}>{note}</Text> : null} end={what ? null : word}
      steps={what ? <Menu label={`Steps for ${row.title}`} side="bottom" align="start" items={what.items} note={what.note} onOpenChange={(next) => { setMenu(next); events.menu(next); if (next) events.opened(row); }} /> : null}
      on={{ onPointerEnter: () => setNear(true), onPointerLeave: () => setNear(false), onFocus: () => setNear(true), onBlur: () => setNear(false) }}
      onPress={() => events.open(row.taskId)} />
    {then.length ? <Row quiet and={{ ...piece('list-row'), 'data-row': thenKey }} press={{ tabIndex: -1 }} name={shown.has(thenKey) ? 'Then' : `Then ${then.map(({ title }) => title).join(', ')}`} label={`${then.length} wait for ${row.title}`} opens={shown.has(thenKey)} onPress={() => events.turn('shown', thenKey)} /> : null}
  </>;
}
