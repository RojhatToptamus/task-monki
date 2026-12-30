import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Attachment, Attachments, StoredAttachment } from '../renderer/parts/Attachment';
import { Avatar } from '../renderer/parts/Avatar';
import { Bubble } from '../renderer/parts/Bubble';
import { Button } from '../renderer/parts/Button';
import { Card } from '../renderer/parts/Card';
import { Character, CharacterChoice, Sits } from '../renderer/parts/Character';
import { CheckSign, Checkbox, Checkboxes } from '../renderer/parts/Checkbox';
import { Code, Log } from '../renderer/parts/Code';
import { Columns, Stage as WalkStage } from '../renderer/parts/Columns';
import { Ask, Composer, ComposerStack, SendControl } from '../renderer/parts/Composer';
import { Dialog } from '../renderer/parts/Dialog';
import { Diff, DiffBand, DiffBlock, DiffFile, DiffFiles, DiffGap, DiffLine, DiffSaid, DiffSuggestion } from '../renderer/parts/Diff';
import { Disclosure, Fold, Opened, OpenLine, StoryLine, StorySteps } from '../renderer/parts/Disclosure';
import { Empty } from '../renderer/parts/Empty';
import { Fact, Facts } from '../renderer/parts/Facts';
import { Field } from '../renderer/parts/Field';
import { Float } from '../renderer/parts/Float';
import { Frame, PageShots, type ShotView } from '../renderer/parts/Frame';
import { Group } from '../renderer/parts/Group';
import { Icon } from '../renderer/parts/Icon';
import { IconButton } from '../renderer/parts/IconButton';
import { LARGE_ICONS, type IconName } from '../renderer/parts/iconSet';
import { FactLine, Line } from '../renderer/parts/Line';
import { Ended, Link, Term } from '../renderer/parts/Link';
import { List } from '../renderer/parts/List';
import { LongText } from '../renderer/parts/LongText';
import { Mark } from '../renderer/parts/Mark';
import { Meter } from '../renderer/parts/Meter';
import { Trend } from '../renderer/parts/Trend';
import { Menu } from '../renderer/parts/Menu';
import { Notice } from '../renderer/parts/Notice';
import { Page, TitleRow } from '../renderer/parts/Page';
import { piece, pieces } from '../renderer/parts/piece';
import { FloatingPane, Pane } from '../renderer/parts/Pane';
import { Prose } from '../renderer/parts/Prose';
import { Quote } from '../renderer/parts/Quote';
import { Row } from '../renderer/parts/Row';
import { SearchField } from '../renderer/parts/SearchField';
import { Section } from '../renderer/parts/Section';
import { Segmented } from '../renderer/parts/Segmented';
import { Select, SelectList } from '../renderer/parts/Select';
import { SideGroup, SideLead, SideList } from '../renderer/parts/SideList';
import { Bone, RowsSkeleton, Skeleton } from '../renderer/parts/Skeleton';
import { Stack, type Gap } from '../renderer/parts/Stack';
import { Stages, State } from '../renderer/parts/State';
import { Switch } from '../renderer/parts/Switch';
import { Table } from '../renderer/parts/Table';
import { TabPanel, Tabs } from '../renderer/parts/Tabs';
import { Text, type TextTone } from '../renderer/parts/Text';
import { TextField } from '../renderer/parts/TextField';
import { Toast } from '../renderer/parts/Toast';
import { LiveLines, Thread, ThreadBlock, Turn, TurnEnd } from '../renderer/parts/Thread';
import { Tooltip, TooltipProvider } from '../renderer/parts/Tooltip';
import { RailChoice, RailItem, Window } from '../renderer/parts/Window';
import type { CharacterId } from '../shared/bot';
import SET from '../renderer/parts/set.json';
import type { DiffLine as ChangedLine } from '../renderer/model/diffEvidence';

const no = () => undefined;
const NUMBERS = [[1, 2.6], [8, 2.1], [10, 1.9], [19, 1.4], [22, 1.4]].map(([day, value]) => ({ at: `2026-12-${String(day).padStart(2, '0')}T08:00:00.000Z`, value: value! }));
const RUNS = { busy: true, pending: true };
const HELD = 'Codex is turned off';

/** A state that needs a pointer or a key, held on its control. */
function See({ as, children }: { as: 'rest' | 'hover' | 'focus' | 'press' | 'held' | 'busy' | 'on'; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (as === 'hover' || as === 'focus' || as === 'press') box.current?.querySelector('button, a, input, textarea')?.setAttribute('data-see', as);
  }, [as]);
  return <span ref={box} className="example__state">{children}<small>{as}</small></span>;
}

/** Copies each rule for the pointer or the focus to the mark that `See` sets, so a picture can show it. */
function showStates(): void {
  const marks = { hover: 'hover', focus: 'focus', active: 'press' } as const;
  const copy = (group: CSSStyleSheet | CSSGroupingRule) => {
    for (const rule of [...group.cssRules]) {
      if (rule instanceof CSSMediaRule && matchMedia(rule.media.mediaText).matches) copy(rule);
      if (!(rule instanceof CSSStyleRule)) continue;
      const selector = Object.entries(marks).reduce((text, [state, mark]) => text.replace(new RegExp(`:${state}(?![\\w-])`, 'g'), `[data-see='${mark}']`), rule.selectorText.replaceAll(':focus-within', ":has([data-see='focus'])"));
      if (selector !== rule.selectorText) group.insertRule(rule.cssText.replace(rule.selectorText, selector), group.cssRules.length);
    }
  };
  for (const sheet of [...document.styleSheets]) if (!sheet.href || sheet.href.startsWith(location.origin)) copy(sheet);
}

/** Holds what the person changes in an example. */
function Try<T>({ from, children }: { from: T; children(value: T, set: (value: T) => void): ReactNode }) {
  const [value, set] = useState(from);
  return children(value, set);
}

const lines = (text: string): ChangedLine[] => {
  let [before, after] = [13, 13];
  return text.split('\n').map((line) => {
    const kind = line[0] === '+' ? 'addition' : line[0] === '-' ? 'deletion' : 'context';
    if (kind !== 'addition') before += 1;
    if (kind !== 'deletion') after += 1;
    return { kind, content: line, ...(kind === 'addition' ? {} : { oldLine: before }), ...(kind === 'deletion' ? {} : { newLine: after }) } as ChangedLine;
  });
};
const picture = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="144" height="96"%3E%3Crect width="144" height="96" fill="%237a8aa0"/%3E%3Crect y="60" width="144" height="36" fill="%234f6b57"/%3E%3C/svg%3E';
const file = (name: string, words: string, more: object = {}) => ({ clientId: name, clientToken: name, file: new File([words], name), kind: 'text' as const, status: 'ready' as const, ...more });
const files = { items: [file('receipt.csv', 'id,total\n1,20')], isDragging: false, interactionBlocked: false, removeBlocked: false, inputRef: { current: null }, selectFiles: no, dragEnter: no, dragOver: no, dragLeave: no, drop: no, remove: no };
const settings = (
  <List label="Agents">
    <Row name="Codex" end={<State>Signed in</State>} opens={false} onPress={no} />
    <Row name="Claude" end={<State tone="failed">Signed out</State>} opens={false} onPress={no} />
    <Row name="Agents at once" note="One more waits until another is done." steps={<Try from="6">{(value, set) => <Select label="Agents at once" value={value} onChange={set} options={['4', '5', '6'].map((option) => ({ value: option, label: option }))} />}</Try>} />
    <Row name="Notifications" steps={<Try from={true}>{(on, set) => <Switch label="Notifications" checked={on} onChange={set} />}</Try>} />
  </List>
);
const work = (
  <List label="Tasks">
    <Row needs="failed" name="Group orders by day" note="Push failed, the remote branch has newer commits" end="6h" onPress={no} />
    <Row needs="you" name="Move secrets out of the build" note="Needs approval" end="6h" onPress={no} />
  </List>
);
const places = (current: string) => <List label="Settings">{['Repositories', 'Agents', 'Models', 'Appearance'].map((name) => <Row key={name} name={name} current={name === current} onPress={no} />)}</List>;
const cards = [
  <Card key="round" title="Round the total" label="Round the total" place="storefront" state={<State tone="waiting">Needs approval</State>} menu={<Menu label="Task options" side="bottom" items={[{ label: 'Archive' }]} />} onOpen={no}><Line><Icon name="pull-request" size={13} label="open" /><Text role="note">#42</Text></Line></Card>,
  <Card key="tax" title="Show the tax of each line in the summary of an order" label="Show the tax" place="storefront" onOpen={no} />,
  <Card key="read" reading title={<Bone />} onOpen={no}><Text role="note"><Bone size="short" /></Text></Card>
];
const tabs = <Try from="overview">{(value, set) => <Tabs label="Task" value={value} onChange={set} options={['Overview', 'Agent', 'Review'].map((label) => ({ value: label.toLowerCase(), label, id: `tab-${label}`, panelId: 'panel' }))} />}</Try>;
const logs = <Try from={true}>{(follow, set) => <Log panes={['api', 'web'].map((name) => ({
  key: name, label: name, follow, onFollow: set, head: { name, state: <State>ready</State> },
  lines: [{ id: 0, source: name, text: name, marker: 'ready' }, ...Array.from({ length: 20 }, (_, line) => ({ id: line + 1, source: name, text: `GET /orders?page=${line} 200` }))]
}))} query="orders" match={{ key: 'line:20:api', occurrence: 0 }} />}</Try>;
const details = <Facts><Fact label="Agent">Codex</Fact><Fact label="Access">Ask me</Fact><Fact label="Base"><code>main</code></Fact></Facts>;
const story = (
  <Stack gap="sections">
    <Card title="Checks failed" note="lint-and-test" steps={[<Button key="fix" look="main">Fix checks</Button>, <Button key="open">Open conversation</Button>]} />
    <Section title="Request"><Text block>Round the total once for each order, and keep the receipts as they are.</Text></Section>
    <Section title="Result" steps={<Button>Open conversation</Button>}><Quote from="Codex">The total is rounded once now.</Quote></Section>
  </Stack>
);

/** Shows its tooltip at once: the focus opens it. */
function Named({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector('button')?.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); }, []);
  return <div ref={box}>{children}</div>;
}

const shot = (id: string, width = 1280, height = 800): ShotView['shots'][number] => ({ id, width, height, read: () => fetch(new URL(`./seedPage/${id}.png`, import.meta.url)).then((picture) => picture.arrayBuffer()) });
/** A page that a change made anew, and as it was. */
const SHOTS: readonly ShotView[] = [
  { value: 'After', label: 'After', shots: [shot('wide-light')] }, { value: 'Before', label: 'Before', shots: [shot('before')] }, { value: 'Phone', label: 'Phone', shots: [shot('phone-light', 390, 844), shot('phone-dark', 390, 844)] }
];

/** What fills a window, and how high its stage is here. */
const STAGES: Record<string, number> = { Window: 420, Page: 460, Pane: 320, Frame: 340, Thread: 420, Menu: 260, Dialog: 380, Float: 380 };

/**
 * A window on the page: what is fixed to a window is fixed to this. A dialog looks for the app when it is drawn, so its
 * stage is the app, stands first, and no other has that name.
 */
function Stage({ name }: { name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [stands, setStands] = useState(false);
  useLayoutEffect(() => {
    if (name === 'Window') box.current?.querySelector(pieces('app'))?.removeAttribute('data-piece');
    setStands(true);
  }, [name, stands]);
  return <div ref={box} className="p-window app-shell example__stage" style={{ height: STAGES[name] }} {...(name === 'Dialog' ? piece('app') : {})}>{stands ? EXAMPLES[name]?.() : null}</div>;
}

/** Each part with every state it has, from the real component. */
export const EXAMPLES: Record<string, () => ReactNode> = {
  Window: () => <Window inert={false} back={{ disabled: false, onClick: no }} forward={{ disabled: true, onClick: no }}
      rail={<><RailItem icon="inbox-waiting" label="Inbox" note="2 tasks waiting" onPress={no} /><RailItem icon="tasks" label="Tasks" current onPress={no} /><RailItem icon="chats" label="Chats" onPress={no} /></>}
      railFoot={<><RailItem icon="failed" label="Update failed" dot failed onPress={no} /><RailItem icon="update" label="Downloading, 42%" dot progress={42} /><RailChoice chosen="office-server"><Menu label="Computer: office-server" icon="desktop" items={[{ label: 'This computer' }]} /></RailChoice><RailItem icon="settings" label="Settings" onPress={no} /></>}>
      <Page title="Tasks" actions={<Button look="main" icon="plus">New task</Button>}>{work}</Page>
    </Window>,
  Page: () => (
    <Page strip={<TitleRow title="Round the total" place="storefront" steps={<Button>Move to review</Button>} menu={<IconButton icon="more" label="Task options" />} door={<IconButton icon="panel" label="Show the panel" opens={false} />} />} title="Round the total" subtitle="storefront" actions={<Button>Open in editor</Button>} tabs={tabs} side={<SideList label="Tasks" title="Tasks">{places('Agents')}</SideList>}
      bar={<><Text role="note">2 files</Text><Line end={<Button>Refresh</Button>} /></>} foot={<Line end={<Button look="main">Request changes</Button>}><Text role="note">1 comment</Text></Line>}>
      <Page label="In another page" tabs={tabs} bar={<Line end={<><Button>Stop</Button><Button look="main">Open app</Button></>}><Text>storefront</Text><State tone="done" live>Ready</State></Line>}><TabPanel id="panel" tab="tab-Overview">{work}</TabPanel></Page>
      <Page title="A name that is changed" subtitle="storefront" field={<TextField label="Name" value="A name that is changed" onChange={no} />} actions={<Button>Open in editor</Button>} />
    </Page>
  ),
  Pane: () => <Page title="Round the total"><FloatingPane><Pane title="Side chat" steps={<><IconButton icon="expand" label="Expand" /><IconButton icon="close" label="Close" /></>} foot={<Text role="note">Answers do not change the task.</Text>}><Bubble>What is net?</Bubble></Pane></FloatingPane></Page>,
  SideList: () => <Line><SideList label="Settings" title="Settings" head={<SearchField label="Find a setting" value="" onChange={no} />}>{places('Agents')}</SideList><SideList label="Feedback" wide foot={null} head={<Segmented label="Show" fills value={"feedback" as string} onChange={no} options={[{ value: 'files', label: 'Files', count: 3 }, { value: 'feedback', label: 'Feedback', count: 2 }]} />}>
    <SideGroup name="To send" count={1}><List><Row name="The cents are lost" note="Major" onPress={no} /></List></SideGroup><Try from={false}>{(open, set) => <SideGroup name="Settled" count={1} open={open} onOpen={() => set(!open)}><List><Row name="Name the limit" note="Marked intentional" onPress={no} /></List></SideGroup>}</Try></SideList>
    <SideList label="Chats" tools={<><IconButton icon="plus" label="New chat" /><IconButton icon="search" label="Find" /></>} foot={<List><Row name="Archived" onPress={no} /></List>}><SideLead label="Monki"><List><Row name="Monki" sign={<Character kind="main" body={32} state="asks" />} current onPress={no} /><Row needs="you" name="Date range" note="Which countries?" onPress={no} /><Row quiet arrives name="Address form" end="Working" onPress={no} /></List></SideLead><SideGroup name="Needs you" open onOpen={no}><List><Row needs="you" name="Install the packages" note={<Text role="note" lines={1}>Asks to run npm ci</Text>} onPress={no} /></List></SideGroup>
      <Try from={true}>{(open, set) => <SideGroup name="Today" open={open} onOpen={() => set(!open)} steps={<IconButton icon="view" label="Group" />}><List><Row name={<Text>Name the total</Text>} end={<State>New</State>} onPress={no} /><Row name="Round the total" current onPress={no} /><Row quiet name="What is net?" end="Working" onPress={no} /><Row name="One of two that are chosen" chosen onPress={no} /><Row name="A name that is changed" field={<TextField label="Name" value="A name that is changed" onChange={no} />} /></List></SideGroup>}</Try></SideList></Line>,
  Columns: () => <Stack gap="sections"><Columns>{['Ready', 'In progress', 'Done'].map((name, index) => <Section key={name} title={name} count={index}><Stack gap="items">{cards.slice(0, index)}</Stack></Section>)}</Columns><Columns kind="grid">{cards}</Columns>
    <Try from={220}>{(width, set) => <Columns kind={{ label: 'Resize the chat', width, min: 160, max: 420, usual: 220, onWidth: set }}><Text block>The first half</Text><Text block>The second half</Text></Columns>}</Try>
    <WalkStage id="round" title="Round the total once" steps={<IconButton icon="side-chat" label="Ask" />} words={<Text block>The cents stay until the sum is there.</Text>}><Code>{'return roundMoney(total);'}</Code></WalkStage></Stack>,
  Stack: () => <Columns>{(['lines', 'items', 'blocks', 'sections'] satisfies Gap[]).map((gap) => <Stack key={gap} gap={gap}><Text>{gap}</Text><Text>One</Text><Text>Two</Text></Stack>)}</Columns>,
  Line: () => <Stack><Line tools end={<IconButton icon="copy" label="Copy" />}><SearchField label="Search" value="" onChange={no} /><Button>YAML</Button></Line><Line fills><TextField label="Name" code value="API_URL" onChange={no} /><Select label="Kind" value="text" options={[{ value: 'text', label: 'Text' }]} /><TextField label="Value" code value="/api" onChange={no} /></Line><Line onSubmit={no}><TextField label="Token" value="" placeholder="Access token" onChange={no} /><Button submits>Connect</Button></Line><Line live end={<Button>Cancel</Button>}><Text role="note"><FactLine facts={['Downloading 42%', 'You can go on']} owed /></Text></Line><Line end={<Button>At the end</Button>}><Avatar name="Nora Lind" /><Text>Nora Lind</Text><Text role="note">2 hours ago</Text></Line><Line wraps list label="Labels">{['parser', 'storefront', 'needs a test'].map((word) => <Text key={word} role="code">{word}</Text>)}</Line></Stack>,
  Thread: () => <Thread label="Chat" atEnd={false} onToEnd={no} foot={<ComposerStack asks={<Ask title="Run this command?" steps={[<Button key="yes" look="main">Yes</Button>, <Button key="no">No</Button>]}><Code>npm ci</Code></Ask>}><Composer toolbarAction={<SendControl state="send" label="Send" onSend={no} />}><TextField lines={1} label="Message" value="" placeholder="Write a message" onChange={no} /></Composer></ComposerStack>} under={<Text block tone="quiet">The next message starts without the earlier words.</Text>}>
    <ThreadBlock><Turn agent="Codex" asked={<Bubble acts={<IconButton copies="Round it once" label="Copy" />}>Round it once.</Bubble>} end={<TurnEnd last now={<OpenLine live lead={<Mark work="running" />} end="0:24" open controls="live" onPress={no}>Running npm test</OpenLine>} end={<OpenLine open={false} onPress={no}>2 files</OpenLine>}><Opened id="live" open><LiveLines text="" /></Opened></TurnEnd>}><Prose text={'The total is rounded **once** now.'} /><OpenLine open={false} onPress={no}>Read 2 files, ran npm test</OpenLine><Prose text="I run the tests again." /></Turn></ThreadBlock></Thread>,
  Text: () => <Stack><Stack gap="items"><Text block role="read">read: an answer that a person reads at length</Text><Text block>body: everything else</Text><Text block>name: the name of a thing</Text><Text block role="note">note: what belongs to it</Text><Text block role="code">code: src/cart/total.ts</Text></Stack>
    <Line wraps>{(['quiet', 'waiting', 'failed', 'done', 'info'] satisfies TextTone[]).map((tone) => <Text key={tone} tone={tone}>{tone}</Text>)}</Line><Text block lines={1}>{'One line of a text that is longer than its place. '.repeat(6)}</Text></Stack>,
  Link: () => <Line wraps><Text>Changed in <Link onPress={no}>rateLimit.ts</Link></Text><See as="hover"><Link href="https://example.com">Open the guide</Link></See><See as="focus"><Link onPress={no}>Show more</Link></See><Text>The total is <Term label="total.ts, line 14" onPoint={no} onPress={no}>rounded once</Term>.</Text></Line>,
  LongText: () => <LongText><Text block>{'The total is rounded once for each line, so a cart with two rates can be one cent off. '.repeat(16)}</Text></LongText>,
  Quote: () => <Stack><Quote from="Codex">The orders page has an Export button. It writes the visible orders to a CSV file with the same columns.</Quote><Quote lines={1}>{'Words that are cut after one line. '.repeat(8)}</Quote><Quote from="Request" lines={2} opens>{'Words that open with a press. '.repeat(20)}</Quote></Stack>,
  Prose: () => <Prose unfinished text={'The total is rounded **once** now, after the sum.\n\n- `src/cart/total.ts` keeps the cents\n  - for each currency\n- a test covers a cart with two rates\n\n```ts\nreturn roundMoney(total);\n```\n\n| Way | What changes | Risk | Lines |\n|---|---|---|---|\n| Round once at the end | The total is rounded after the sum, not for each line | It can differ by a cent from a receipt | 4 |\n| Whole cents | Every price goes in and out as a whole number of cents | Every caller **chan'} />,
  Code: () => <Stack><Code>{'$ npm test\n\n  6 passed (6)\n  Duration 1.2s'}</Code><Code copies="npm run gate">npm run gate</Code><Code whole copies="const total = round(sum);">{'const total = round(sum);\nreturn total; // a line that goes on is never broken, and scrolls sideways where its place is too narrow for all of it'}</Code><Code label="The end of the log" fixed from="end">{Array.from({ length: 30 }, (_, line) => `line ${line + 1}`).join('\n')}</Code>{logs}</Stack>,
  Diff: () => <Stack><Try from={false}>{(open, set) => <Diff path="src/receipts/receipt.ts" additions={1} deletions={0} open={open} onOpen={() => set(!open)} lines={lines('+const net = sum(lines);')} />}</Try><Diff path="src/cart/total.ts" additions={1} deletions={1} steps={<IconButton icon="more" label="More" />} lines={lines(' const total = lines.reduce(sum, 0);\n-return Math.round(total);\n+return roundMoney(total);')}><Line><Avatar name="Nora Lind" /><Text>Does this keep the cents?</Text></Line></Diff>
    <DiffFiles numbers={44}>
      <DiffFile label="Feedback without a location"><DiffBand current><DiffSaid head={<><Text role="note" tone="failed">Major</Text><Text>Receipts are not in this change</Text></>} steps={<><IconButton icon="side-chat" label="Ask" /><IconButton icon="close" label="Dismiss" /></>}><Text block>The old ones keep the wrong total.</Text></DiffSaid></DiffBand></DiffFile>
      <Try from={true}>{(open, set) => <DiffFile path="src/cart/total.ts" sign={<Icon name="file-code" size={13} />} additions={1} deletions={1} open={open} onOpen={() => set(!open)} notes={<Text role="note" tone="failed">1 major</Text>}
        steps={<><CheckSign label="Viewed" checked={!open} onChange={(viewed) => set(!viewed)} /><IconButton icon="more" label="More" /><IconButton icon="expand" label="Full screen" /></>} rest={<List><Row name="The cents are lost" end={<Text role="note" tone="failed">Major</Text>} onPress={no} /></List>}>
        <DiffBlock words="Round once" symbol="total()">
          <DiffGap words="12 unchanged lines" heading="export function total() {" onPress={no} steps={<><IconButton icon="lines-above" label="Expand up" /><IconButton icon="lines-below" label="Expand down" /></>} />
          {lines(' const total = lines.reduce(sum, 0);\n-return Math.round(total);\n+return roundMoney(total);').map((line, index) => <DiffLine key={index} line={line} onComment={no} chosen={index === 1}>{index === 2 ? <>
            <DiffBand><DiffSaid who={{ name: 'Nora Lind' }} head={<><Text>Nora Lind</Text><Text role="note">2h</Text></>} steps={<Button>Add to request</Button>}><Text block>Does this keep the cents?</Text><DiffSuggestion lines={['return roundMoney(total, 2);']} replaced={['return roundMoney(total);']} /></DiffSaid><DiffSaid who={{ name: 'Ben' }} head={<Text>Ben</Text>}><Text block>It does.</Text></DiffSaid></DiffBand>
            <DiffBand folded end={<Button>Restore</Button>}><Text role="note">Minor</Text><Text role="note" struck lines={1}>Name the limit</Text><Text role="note">Marked intentional</Text></DiffBand>
          </> : null}</DiffLine>)}
        </DiffBlock>
      </DiffFile>}</Try>
    </DiffFiles></Stack>,
  Frame: () => <><Card title="Faster landing page" steps={<Button look="main">Merge…</Button>}><Try from="After">{(value, set) => <PageShots id="shots" label="/start" views={SHOTS} value={value} onChange={set} />}</Try></Card>{(['tablet', 'phone', 'window'] as const).map((device) => <Frame key={device} label={`Checkout, ${device}`} device={device}>{device === 'window' ? <Page title="Keep the receipts" titleScrolls tabs={tabs} about={<Line wraps><State tone="done">Merged</State><Text role="note">storefront</Text></Line>}>{story}</Page> : <Page title="Checkout"><Text>2 items</Text></Page>}</Frame>)}</>,
  Button: () => <Stack>
    {(['main', 'plain', 'danger'] as const).map((look) => <Line key={look} wraps><See as="rest"><Button look={look}>{look}</Button></See><See as="hover"><Button look={look}>{look}</Button></See><See as="press"><Button look={look}>{look}</Button></See><See as="focus"><Button look={look}>{look}</Button></See><See as="held"><Button look={look} held={HELD}>{look}</Button></See><See as="busy"><Button look={look} state={RUNS} busy="Working…">{look}</Button></See></Line>)}
    <Line><Button icon="plus">New task</Button><Button disabled>While another runs</Button></Line>
    <Section title="At the end of a head" steps={<Button>Without a ground</Button>}><Text role="note">The place takes the ground away.</Text></Section>
    <Card title="Needs changes" steps={[<Button key="ask" look="main" held={HELD}>Request changes</Button>, <Button key="again" held={HELD}>Run review again</Button>]} />
  </Stack>,
  IconButton: () => <Line wraps><See as="rest"><IconButton icon="more" label="More" /></See><See as="hover"><IconButton icon="again" label="Refresh" /></See><See as="press"><IconButton icon="again" label="Refresh" /></See><See as="focus"><IconButton icon="again" label="Refresh" /></See><See as="on"><IconButton icon="point" label="Point at the page" pressed /></See><See as="held"><IconButton icon="again" label="Refresh" held="The runner is offline" /></See><See as="busy"><IconButton icon="again" label="Refresh" busy /></See><IconButton copies="npm ci" label="Copy command" /></Line>,
  Field: () => <Columns><Field label="Name" help="Shown in place of your email"><Try from="Nora Lind">{(value, set) => <TextField value={value} onChange={set} />}</Try></Field><Field label="Branch" error="No branch has this name"><TextField code value="mian" onChange={no} /></Field><Field label="Description" end={<Button>Refine</Button>}><Try from="storefront">{(value, set) => <Select label="Project" fills value={value} onChange={set} options={['storefront', 'mobile'].map((option) => ({ value: option, label: option }))} />}</Try></Field></Columns>,
  TextField: () => <Stack><Columns><See as="rest"><TextField label="Rest" value="" placeholder="Named by its first words" onChange={no} /></See><See as="hover"><TextField label="Hover" value="Round the total" onChange={no} /></See><See as="focus"><TextField label="Focus" value="Round the total" onChange={no} /></See><See as="held"><TextField label="Held" value="Round the total" disabled onChange={no} /></See></Columns><Try from="Round the total once for each order.">{(value, set) => <TextField label="Description" lines={3} value={value} onChange={set} />}</Try></Stack>,
  SearchField: () => <Columns><Try from="">{(value, set) => <SearchField label="Search previews" value={value} onChange={set} />}</Try><Try from="orders">{(value, set) => <SearchField label="Search tasks" value={value} onChange={set} />}</Try><See as="focus"><SearchField label="Search files" value="" onChange={no} /></See></Columns>,
  Select: () => <Stack><Try from="6">{(value, set) => <Line wraps><Select label="Agents at once" value={value} onChange={set} options={['4', '5', '6'].map((option) => ({ value: option, label: option }))} /><See as="hover"><Select label="Hover" value={value} options={[{ value, label: value }]} /></See><See as="held"><Select label="Held" value={value} disabled options={[{ value, label: value }]} /></See><Select label="Empty" value="" options={[{ value: 'a', label: 'A branch' }]} placeholder="Choose a branch" /></Line>}</Try>{settings}<Try from="storefront">{(value, set) => <SelectList label="Checkout" search={{ placeholder: 'Filter by branch or folder' }} onChoose={set} groups={[{ key: 'all', choices: ['storefront', 'mobile', 'docs'].map((name) => ({ value: name, label: name, detail: `~/work/${name}`, chosen: name === value })) }]} />}</Try></Stack>,
  Menu: () => <Page><Line><Menu open label="Task" side="bottom" align="start" items={[{ label: 'Rename' }, { label: 'Pin', shortcut: '⌘P' }, { label: 'Ask me', pressed: true }, { label: 'Open with', separated: true, items: [{ label: 'Editor' }] }, { label: 'Push', disabled: true, disabledReason: 'The branch has no remote' }, { label: 'Delete', danger: true, separated: true }]} /><Text role="note">In <Menu look="word" label="Projects" trigger="storefront" items={[{ label: 'website' }]} /></Text></Line></Page>,
  Checkbox: () => <Stack gap="items"><Try from={true}>{(on, set) => <><Checkbox label="Delete the branch" checked={on} onChange={set} /><Checkbox label="Ask again" note="Nora reviews it once more" checked={!on} onChange={(next) => set(!next)} /></>}</Try><Checkbox label="Held" checked disabled onChange={no} /><Line><CheckSign label="Viewed" checked onChange={no} /></Line><Try from="csv">{(value, set) => <><Checkbox among="format" label="CSV" note="One line for each order" checked={value === 'csv'} onChange={() => set('csv')} /><Checkbox among="format" label="JSON" checked={value === 'json'} onChange={() => set('json')} /></>}</Try><Field group label="Phases" end={<Text role="note">All phases</Text>}><Try from={['Review'] as string[]}>{(chosen, set) => <Checkboxes options={['Ready', 'In progress', 'Review', 'Done'].map((label) => ({ value: label, label }))} chosen={chosen} onChange={set} />}</Try></Field></Stack>,
  Switch: () => <Line wraps><Try from={true}>{(on, set) => <><See as="on"><Switch label="On" checked={on} onChange={set} /></See><See as="rest"><Switch label="Off" checked={!on} onChange={(next) => set(!next)} /></See></>}</Try><See as="focus"><Switch label="Focus" checked onChange={no} /></See><See as="held"><Switch label="Held" checked={false} disabled onChange={no} /></See></Line>,
  Segmented: () => <Line wraps><Try from="squash">{(value, set) => <Segmented label="Merge as" value={value} onChange={set} options={[{ value: 'squash', label: 'Squash' }, { value: 'merge', label: 'Merge' }, { value: 'rebase', label: 'Rebase', held: 'The repository does not allow it' }]} />}</Try><Try from="files">{(value, set) => <Segmented label="Show" panel="part-Segmented" value={value} onChange={set} options={[{ value: 'files', label: 'Files', count: 4 }, { value: 'feedback', label: 'Feedback', count: 2 }]} />}</Try><Try from="tablet">{(value, set) => <Segmented label="Device" value={value} onChange={set} options={[{ value: 'desktop', label: 'Desktop', icon: 'desktop' }, { value: 'tablet', label: 'Tablet', icon: 'tablet' }]} />}</Try></Line>,
  Tabs: () => tabs,
  Composer: () => <Stack><Composer line toolbarAction={<Button look="main">Commit</Button>}><TextField label="A note" lines={1} value="" placeholder="Add a note" onChange={no} /></Composer><Composer attachments={files} toolbarStart={<Menu look="chip" label="Access" trigger="Ask me" selection="single" items={[{ label: 'Can read', pressed: false }, { label: 'Ask me', pressed: true }]} />} toolbarAction={<SendControl state="send" label="Send" onSend={no} />} hint="Codex is ready"><TextField lines={3} label="Request" value="" placeholder="What the agent does" onChange={no} /></Composer>
    {([<Ask key="short" title="Does the booking fee come back too?" steps={[<Button key="a" look="main">Pay it back</Button>, <Button key="b">Keep it</Button>, <Button key="c">Later</Button>]} />, <Ask key="why" title="How should refunds show up in the export of the orders?" note="I’d use negative amounts. Only the date range is waiting on this." steps={[<Button key="a" look="main">As negative amounts</Button>, <Button key="b">Leave them out</Button>, <Button key="c">Later</Button>]} />,
      <Ask key="rows" title="Which receipts change?" steps={<Button>Later</Button>}><List><Row whole name="Only new ones, from the day of the release on" end="⌘1" onPress={no} /><Row whole name="All of them" end="⌘2" onPress={no} /></List></Ask>,
      <Ask key="command" title="Run this command?" note="It downloads 214 packages." steps={[<Button key="yes" look="main">Yes</Button>, <Button key="no">No</Button>]}><Code label="Command">npm ci</Code></Ask>]).map((ask) => <ComposerStack key={ask.key} asks={ask}><Composer line toolbarAction={<SendControl state="send" label="Send" onSend={no} />}><TextField lines={1} label="Message" value="" placeholder="Or write your own answer" onChange={no} /></Composer></ComposerStack>)}
    <ComposerStack waiting={<List><Row name={<Text role="note">When Codex is done</Text>} /><Row name="Then write the note for the release." steps={<><IconButton icon="edit" label="Edit" /><IconButton icon="close" label="Remove" /></>} /></List>}><Composer error="The message was not sent." toolbarAction={<SendControl state="send" label="Send" onSend={no} />}><TextField lines={1} label="Message" value="And one line at rest" onChange={no} /></Composer></ComposerStack><Line><See as="busy"><SendControl state="stop" label="Send" onStop={no} /></See><See as="held"><SendControl state="send" label="Send" disabled onSend={no} /></See></Line></Stack>,
  Attachment: () => <Attachments label="Files"><Attachment item={file('receipt.csv', 'id,total\n1,20')} disabled={false} onRemove={no} /><Attachment item={file('page.svg', '<svg/>', { kind: 'image', previewUrl: picture })} disabled={false} onRemove={no} /><Attachment item={file('archive.zip', 'x', { kind: 'file', status: 'error', error: 'This file is too large' })} disabled={false} onRemove={no} /><StoredAttachment attachment={{ id: 'a', displayName: 'notes.txt', kind: 'text', mediaType: 'text/plain', byteCount: 2048, ordinal: 0, sha256: '', createdAt: '' }} /><StoredAttachment attachment={{ id: 'b', displayName: 'plan.pdf', kind: 'file', mediaType: 'application/pdf', byteCount: 2048, ordinal: 1, sha256: '', createdAt: '', fault: 'MISSING' }} /></Attachments>,
  Icon: () => <Stack><Line wraps>{(Object.keys(LARGE_ICONS) as IconName[]).map((name) => <Tooltip key={name} label={name}><span><Icon name={name} label={name} /></span></Tooltip>)}</Line><Line wraps>{(['done', 'failed', 'needs-you', 'working', 'branch', 'chevron-down'] as const).map((name) => <Icon key={name} name={name} size={13} label={name} />)}</Line><Line>{(['quiet', 'waiting', 'failed'] as const).map((tone) => <Icon key={tone} name="review" tone={tone} label={tone} />)}</Line></Stack>,
  Avatar: () => <Line><Avatar name="Nora Lind" /><Avatar name="Ben" /><Avatar name={undefined} /></Line>,
  Mark: () => <Stack><Line>{(['codex', 'claude-agent-acp', 'opencode', 'grok-acp', 'antigravity-acp'] as const).map((agent) => <Mark key={agent} agent={agent} />)}</Line><Line>{(['thinking', 'running', 'waiting', 'done'] as const).map((state) => <Mark key={state} work={state} />)}</Line><Line><Mark accent="var(--accent)" /></Line></Stack>,
  Meter: () => <List label="Your agents">{[['Codex', 38], ['Claude', 81], ['Grok', 4]].map(([name, percent]) => <Row key={name} name={name} end={<><Meter label={`Left of the limit of ${name}`} percent={Number(percent)} /><Text role="note">{percent}% left</Text></>} />)}</List>,
  Trend: () => <Stack>
    <Line><Text role="figure">1.4 s</Text><Text tone="quiet">2.6 s three weeks ago</Text></Line>
    <Trend label="1.4 s now, 2.6 s three weeks ago, the goal is at most 1 s" values={NUMBERS} target={1} points={[{ ...NUMBERS[1]!, label: 'Smaller hero image', onPress: no }, { ...NUMBERS[2]!, label: 'Load the map late', onPress: no }, { ...NUMBERS[3]!, label: 'Lazy map', onPress: no }]} />
    <List label="Other goals"><Row name="No more any in the code" end={<><Trend label="38 left now" values={NUMBERS} /><Text>38 left</Text></>} onPress={no} /><Row name={<Text role="read" tone="quiet"><Menu look="word" label="Kind of work" trigger="Small fixes" items={[{ label: 'Tests' }]} /> go to <Ended mark="."><Link word onPress={no}>Grok 5, low</Link></Ended></Text>} steps={<Menu label="Steps" items={[{ label: 'Remove' }]} />} /></List>
  </Stack>,
  Character: () => <Columns kind="grid">{(['here', 'listening', 'thinking', 'working', 'asks', 'resting', 'off'] as const).map((state, index) => (
    <Stack key={state} gap="lines"><Sits id={state} kind="main" body={32} state={state} running={index} label={state} words={state}><Card title="Round the total" /></Sits></Stack>
  ))}<Card title="In a list"><List>{(['main', 'product', 'factory', 'reviewer', 'triage'] as const).map((kind) => <Row key={kind} sign={<Character kind={kind} body={32} state="here" />} name={kind} />)}</List></Card>
    <Sits id="sits" still kind="factory" body={72} state="here" label="Factory" title="Factory" step={<Button>Name and look…</Button>}><Card title="Round the total" /></Sits>
    <Try from={'main' as CharacterId}>{(value, set) => <Field label="Look"><CharacterChoice value={value} onChange={set} /></Field>}</Try></Columns>,
  State: () => <Stack><Stages label="Lifecycle" stages={[{ key: 'ready', label: 'Ready', state: 'done' }, { key: 'progress', label: 'In progress', state: 'done' }, { key: 'review', label: 'Review', state: 'current', glyph: 'waiting', said: 'Needs changes' }, { key: 'done', label: 'Done', state: 'upcoming' }]} /><Line wraps><State>Not connected</State><State tone="waiting" sign>Needs you</State><State tone="failed" sign>Failed</State><State tone="done" sign>Passed</State><State tone="info" sign>Working</State></Line>
    <Columns>{([['waiting', 'Needs approval'], ['info', 'Running'], ['failed', 'Push failed'], ['done', 'Completed'], ['quiet', 'Merged']] as const).map(([tone, word]) => <Card key={word} title={word} onOpen={no}><State tone={tone}>{word}</State></Card>)}</Columns></Stack>,
  Notice: () => <Stack><Notice action={<Button>Retry</Button>} detail="ENOENT: no such file or directory">The checkouts could not be read.</Notice><Notice tone="waiting">Two commits are from another author.</Notice><Notice tone="waiting" action={<Button>Open</Button>}>Another chat changes <Text role="code">src/cart/total.ts</Text> too.</Notice></Stack>,
  Empty: () => <Stack><Empty live>This computer is starting</Empty><Empty action={<Button>New Design</Button>}>No Designs</Empty><Empty size="sm">No files</Empty></Stack>,
  Skeleton: () => <Columns><Stack gap="lines"><Skeleton><RowsSkeleton lines={2} /></Skeleton></Stack><Stack gap="items"><Bone size="short" /><Bone size="medium" /><Bone /></Stack></Columns>,
  Card: () => <Stack>
    <Card title="Push failed" note="The remote branch has commits that are not here." steps={[<Button key="pull" look="main">Pull and push</Button>, <Button key="open">Open conversation</Button>]} />
    <Card title="Needs changes" note="Committed, not pushed" steps={[<Button key="ask" look="main" held={HELD}>Request changes</Button>, <Button key="again">Run review again</Button>]}><Text role="note">2 findings</Text></Card>
    <Columns><Card label="Round the total" title="Round the total" onOpen={no}><State tone="waiting">Needs you</State></Card><Card label="Show the tax" title="Show the tax" onOpen={no}><State>Ready</State></Card></Columns><Columns kind="grid">{cards}</Columns>
    <Columns><Card label="A name that is changed" title="A name that is changed" field={<TextField label="Name" value="A name that is changed" onChange={no} />} onOpen={no}><State>Ready</State></Card></Columns>
    {settings}
    <Card waits title="Which receipts change?"><List><Row whole name="Only new ones" note="Old receipts keep their sum" end="⌘1" onPress={no} /><Row whole name="All of them" end="⌘2" onPress={no} /></List></Card>
  </Stack>,
  Group: () => <Columns><Group label="Your answers"><Stack gap="lines"><Text role="note" block>Which receipts change?</Text><Text block>Only new ones</Text></Stack></Group><Group title="Details">{details}</Group><Group title="History" steps={<Button>Show all</Button>}><List label="History"><Row name="Pushed" end="2h" /><Row needs="failed" name="Checks failed" end="1h" /></List></Group></Columns>,
  Section: () => <Stack gap="sections"><Section title="Review" count={28}><Text role="note">What it holds</Text></Section><Section title="Request" steps={<Button>Edit</Button>}><Text block>Round the total once for each order.</Text></Section><Section title="Result"><Section title="Files"><Text role="code">src/cart/total.ts</Text></Section></Section></Stack>,
  List: () => <Stack gap="sections">{work}{settings}<Group title="In a group">{work}<List><Row name="Follow-up implementation completed, with a name that is longer than the narrow column that its group stands in at the side of a story, so it takes a second line" note="Agent" end="2:07 PM" /></List></Group></Stack>,
  Row: () => <List><Row name="Only a name" /><Row name="codex/round-total" code end={<State tone="done">Merged</State>} /><Row name="A place" note="With a line under it" end="2h" onPress={no} /><Row needs="you" name="A place with steps on it" note="Needs approval" steps={<><Button>Deny</Button><Button look="main">Allow once</Button><Text role="note">4h</Text></>} onPress={no} /><Row name="The chosen one" current onPress={no} /><Row quiet name="One that was read" onPress={no} /><Row number={1} name="The first of two" end="Major" onPress={no} /><Try from={true}>{(open, set) => <Row name="Opens" end={<State>Signed in</State>} opens={open} onPress={() => set(!open)}><Text block>What stands under it</Text></Row>}</Try><Row whole name="A name that a person reads to its end, so it goes on in the next line where the first one has no more room for all of its words, as an answer to a question does" /><Row name="Held for now" disabled onPress={no} /><Row name="Out of the app" href="https://example.com" steps={<IconButton icon="more" label="More" />} /></List>,
  Table: () => <Stack><Card><Table label="Usage" columns={['Person', { label: 'Requests', kind: 'number' }, { label: 'Actions', kind: 'steps' }]} rows={[{ key: 'nora', lead: <Avatar name="Nora Lind" />, note: 'nora@example.com', cells: ['Nora Lind', '1.2K', <Menu key="menu" label="Actions for Nora" side="bottom" items={[{ label: 'Remove', danger: true }]} />] }]} /></Card><Card><Table label="People" columns={['Person', 'Role', 'State', { label: 'Since', kind: 'more' }]} rows={[{ key: 'nora', cells: ['Nora Lind', 'Owner', <State key="state" tone="done">Active</State>, 'May 2026'], onOpen: no }, { key: 'ben', cells: ['Ben Ode', 'Member', <State key="state" tone="waiting">Invited</State>, null], onOpen: no }]} /></Card></Stack>,
  Facts: () => <Columns>{details}<Facts wraps><Fact label="Folder">{'/Users/nora/Projects/storefront/worktrees/round-the-total-once-for-each-order'}</Fact></Facts></Columns>,
  Disclosure: () => <Stack gap="items"><Disclosure label="Ran npm test" end="12 lines"><Code>6 passed</Code></Disclosure><Disclosure label="Instruction" open><Text block>Fix only the findings above.</Text></Disclosure>
    <Try from={true}>{(open, set) => <Fold label="Brief" open={open} onOpen={set} words="Round the total once"><Columns kind="facts"><Quote from="Request">Round the total once.</Quote><Quote from="Codex">It is rounded after the sum.</Quote></Columns></Fold>}</Try><Try from={true}>{(open, set) => <><OpenLine open={open} controls="opened" end="2 files" onPress={() => set(!open)}>Ran npm test</OpenLine><Opened id="opened" open={open} inner><OpenLine>Read src/cart/total.ts</OpenLine></Opened></>}</Try><OpenLine live lead={<Mark work="thinking" />} end="0:12">Thinking</OpenLine><StoryLine now="Thinking" end="0:02" /><StoryLine now="writing to Codex in Address form" end="0:21" label="3 steps" onPress={no}>Read storefront, started 3 tasks</StoryLine><StoryLine open label="2 steps" onPress={no}>Started 3 tasks, read storefront</StoryLine><StorySteps steps={[{ key: 'a', time: '19:00', words: 'Read storefront', note: 'export.ts, orders.ts' }, { key: 'b', time: '19:01', words: 'Started Address form' }]} /></Stack>,
  Bubble: () => <Stack><Bubble>Round the total once, not per line.</Bubble><Bubble>{'> Tax is added to each line.\n\nAdd it to the total.'}</Bubble><Bubble from="Ben Ode">And keep the receipts as they are.</Bubble><Bubble failed state="Not sent: the agent is not installed" steps={<Link onPress={no}>Send again</Link>}>Name it total.</Bubble><Bubble failed state="Not sent: Git failed." detail="fatal: not a valid object name: 'main'" steps={<Link onPress={no}>Send again</Link>}>Add a test.</Bubble></Stack>,
  Dialog: () => <Try from={true}>{(open, set) => <Page title="Tasks" actions={<Button onPress={() => set(true)}>Delete</Button>}>{work}{open ? <Dialog title="Delete “Round the total”?" width="question" detail="Its messages and files are deleted. This cannot be undone." onClose={() => set(false)} action={<Button look="danger" onPress={() => set(false)}>Delete task</Button>}><Checkbox label="Also delete its worktree" checked onChange={no} /></Dialog> : null}</Page>}</Try>,
  Float: () => <><Page title="Agent" width="read"><Bubble>Round the total once, not per line.</Bubble><Float label="Find" at="top"><SearchField label="Find in this chat" value="round" onChange={no} /><Line end={<><Text role="note">1 of 2</Text><IconButton icon="chevron-down" label="Next" /><IconButton icon="close" label="Close" /></>} /></Float><Float label="Selected words" at="words" place={{ left: 24, top: 120 }}><Button>Reply</Button></Float><Float label="To the end" at="end"><IconButton icon="down" label="To the end" /></Float></Page><Page title="Review"><Float label="Request" at="foot" title="Request changes" onClose={no}><Text>2 comments</Text><Text>Round the total once for each order.</Text><Line end={<Button look="main">Send request</Button>} /></Float></Page></>,
  Tooltip: () => <Named><Line><IconButton icon="again" label="Refresh" shortcut="⌘R" /></Line></Named>,
  Toast: () => <Line><Toast notification={{ id: 'a', tone: 'success', message: 'Task archived.', action: { label: 'Undo', onSelect: no } }} onAction={no} onHold={no} /><Toast notification={{ id: 'b', tone: 'error', message: 'The link could not be copied.' }} onAction={no} onHold={no} /></Line>
};

const sources = import.meta.glob<string>('../renderer/parts/[A-Z]*.tsx', { query: '?raw', import: 'default', eager: true });
/** What a part is for, as its own file says it. */
export const jobOf = (name: string): string => {
  const source = sources[`../renderer/parts/${name}.tsx`] ?? '';
  const before = source.slice(0, Math.max(0, source.search(new RegExp(`export (?:const|function) ${name}\\b`))));
  return (/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/.exec(before)?.[1] ?? '').replace(/^\s*\* ?/gm, '').replace(/ \(DESIGN\.md[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
};

const THEMES = ['graphite', 'umber', 'nocturne', 'blueprint'] as const;

/** Every part and every state, in both modes and the four themes. */
export function PartsPage() {
  const asked = new URLSearchParams(location.search);
  const [mode, setMode] = useState(asked.get('mode') ?? 'dark');
  const [theme, setTheme] = useState(asked.get('theme') ?? THEMES[0]);
  useLayoutEffect(() => { Object.assign(document.documentElement.dataset, { mode, theme, inputModality: 'keyboard' }); }, [mode, theme]);
  useEffect(showStates, []);
  return (
    <TooltipProvider><div className="p-window app-shell"><Page title="Parts" subtitle="Everything that a page is made of. A page puts these together and names no color, size or space." actions={<>
      <Segmented label="Mode" value={mode} onChange={setMode} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
      <Segmented label="Theme" value={theme} onChange={setTheme} options={THEMES.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))} />
    </>}>
      {Object.entries(SET).map(([kind, names]) => (
        <Section key={kind} title={kind}>
          {names.map((name) => (
            <div key={name} className="example" id={name}>
              <div className="example__words"><Stack gap="lines"><Text>{name}</Text><Text role="note" block>{jobOf(name).split('`').map((words, index) => (index % 2 ? <code key={index}>{words}</code> : words))}</Text></Stack></div>
              {STAGES[name] ? <Stage name={name} /> : <div>{EXAMPLES[name]?.()}</div>}
            </div>
          ))}
        </Section>
      ))}
    </Page></div></TooltipProvider>
  );
}
