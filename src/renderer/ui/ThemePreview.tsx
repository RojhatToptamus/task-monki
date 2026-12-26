import type { TaskCardVM } from '../model/taskView';
import { Window } from '../parts/Window';
import { RAIL, RailItem } from './AppNavigation';
import { Icon } from '../parts/Icon';
import { TaskCard } from './TaskLists';
import { TasksHead } from './TasksHead';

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
    <section className="tm-theme-preview" aria-label={`Preview of ${preset}, ${mode}`}>
      <div className="tm-theme-preview__window" inert aria-hidden="true">
        <Window inert={false} chromeInert={false} railInert={false} back={held} forward={held}
          newTask={<button type="button" className="primary-button button--sm tm-newtask"><Icon name="plus" size={13} /><span>New task</span></button>}
          rail={(
            <>
              {Object.entries(pages).map(([page, item]) => <RailItem key={page} {...item} active={page === 'tasks'} onClick={nothing} />)}
              <div className="tm-rail__spacer" />
              <RailItem {...settings} active={false} onClick={nothing} />
            </>
          )}>
          <div className="tm-main">
            <TasksHead view="review" boards={[]} onShowTasksView={nothing} />
            <div className="tm-main__panel">
              <div className="tm-grid"><div className="tm-grid__inner">{CARDS.map((card) => <TaskCard key={card.id} vm={card} onSelect={nothing} />)}</div></div>
            </div>
          </div>
        </Window>
      </div>
    </section>
  );
}
