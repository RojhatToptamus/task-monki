import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { useDialogFocusBoundary } from '../../parts/dialogFocus';
import { IconButton } from '../../parts/IconButton';
import { Pane } from '../../parts/Pane';
import { shortcut } from '../../parts/shortcut';
import { Tabs } from '../../parts/Tabs';

/** What a bot holds beside its talk. */
export type BotView = 'goals' | 'memory' | 'agents';
export const BOT_VIEWS: ReadonlyArray<{ value: BotView; label: string }> = [{ value: 'goals', label: 'Goals' }, { value: 'memory', label: 'Memory' }, { value: 'agents', label: 'Agents' }];
export const botViewTab = (view: BotView) => `bot-view-${view}`;

/** What stood beside each bot, for as long as the window is open. */
const left = new Map<string, { open: boolean; view: BotView }>();

export interface BotBeside {
  /** What stands beside the chat now. */
  view: BotView | undefined;
  /** What stood there last, which a press on the sign brings back. */
  last: BotView;
  show(view: BotView | undefined): void;
}

/** The panel beside a bot's chat, as the person left it. Over the page it is open only for a look: another chat, or a smaller window, closes it. */
export function useBotBeside(botId: string | undefined, { docked, led }: { docked: boolean; led: boolean }): BotBeside {
  const [, setTurns] = useState(0);
  const known = botId ? left.get(botId) : undefined;
  const last = known?.view ?? 'goals';
  const show = (view: BotView | undefined) => {
    if (!botId) return;
    left.set(botId, { open: Boolean(view), view: view ?? last });
    setTurns((count) => count + 1);
  };
  useEffect(() => {
    if (docked || led || !botId || !left.get(botId)?.open) return;
    left.set(botId, { ...left.get(botId)!, open: false });
    setTurns((count) => count + 1);
  }, [botId, docked, led]);
  return { view: known?.open ? known.view : undefined, last, show };
}

/** Opens and closes the panel, at one place of the window: the end of its first line. */
export function BotDoor({ ref, open, onPress }: { ref?: Ref<HTMLButtonElement>; open: boolean; onPress(): void }) {
  return <IconButton {...(ref ? { ref } : {})} icon="panel" label={open ? 'Hide the panel' : 'Show Goals, Memory and Agents'} shortcut={shortcut('B', { shift: true })} opens={open} onPress={onPress} />;
}

/** The sheet beside the chat of a bot: its goals, what it remembers, or its agents. */
export function BotPanel({ name, view, docked, door, shut, onView, onClose, children }: {
  name: string;
  view: BotView;
  docked: boolean;
  /** The step that opened it, and the one in its head that closes it. */
  door: RefObject<HTMLButtonElement | null>;
  shut: RefObject<HTMLButtonElement | null>;
  onView(view: BotView): void;
  onClose(): void;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  useDialogFocusBoundary({ dialogRef: root, fallbackReturnFocusRef: door, trapFocus: false, busy: false, onClose, active: !docked });
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !docked) return;
    event.preventDefault();
    onClose();
  };
  return (
    <Pane ref={root} label={`${BOT_VIEWS.find(({ value }) => value === view)!.label} of ${name}`} headed={view === 'goals'} panel={{ id: 'bot-panel', tab: botViewTab(view) }} onKeyDown={onKeyDown}
      views={<Tabs label={name} value={view} onChange={onView} options={BOT_VIEWS.map((option) => ({ ...option, id: botViewTab(option.value), panelId: 'bot-panel' }))} />} steps={<BotDoor ref={shut} open onPress={onClose} />}>
      {children}
    </Pane>
  );
}
