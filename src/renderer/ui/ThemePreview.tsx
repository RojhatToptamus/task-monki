import type { TaskCardVM } from '../model/taskView';
import { Button } from '../parts/Button';
import { Columns } from '../parts/Columns';
import { Frame } from '../parts/Frame';
import { Page } from '../parts/Page';
import { Window } from '../parts/Window';
import { RAIL, RailItem } from './AppNavigation';
import { TaskCard } from './TaskLists';
import { tasksHead } from './TasksHead';

const CARDS: readonly TaskCardVM[] = [
  { id: 'theme-1', title: 'Rate-limit the public API', meta: 'acme-api', stateLabel: 'Ready for review', stateTone: 'action' },
  { id: 'theme-2', title: 'Add Focus Mode for long notes', meta: 'cedar-notes', stateLabel: 'Reviewing', stateTone: 'info' },
  { id: 'theme-3', title: 'Keep the draft when a note closes', meta: 'cedar-notes', stateLabel: 'Review passed', stateTone: 'success' }
].map((card) => ({ ...card, stateTone: card.stateTone as TaskCardVM['stateTone'], repositoryId: card.meta, stateInFlight: false, showState: true, archived: false }));

const nothing = () => undefined;
const held = { disabled: true, onClick: nothing };

/** A small picture of the app in the chosen theme: the app's own frame, rail, page head and cards, which take no input. */
export function ThemePreview({ preset, mode }: { preset: string; mode: 'light' | 'dark' }) {
  const { settings, ...pages } = RAIL;
  return (
    <Frame label={`Preview of ${preset}, ${mode}`} device="window">
      <Window inert={false} chromeInert={false} railInert={false} back={held} forward={held}
        newTask={<Button look="main" icon="plus">New task</Button>}
        rail={Object.entries(pages).map(([page, item]) => <RailItem key={page} {...item} active={page === 'tasks'} onClick={nothing} />)}
        railFoot={<RailItem {...settings} active={false} onClick={nothing} />}>
        <Page {...tasksHead({ view: 'review', boards: [], onShowTasksView: nothing })}>
          <Columns kind="grid">{CARDS.map((card) => <TaskCard key={card.id} vm={card} onSelect={nothing} />)}</Columns>
        </Page>
      </Window>
    </Frame>
  );
}
