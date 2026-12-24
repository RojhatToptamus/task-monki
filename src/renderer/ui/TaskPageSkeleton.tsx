import { AccessibleTab } from './AccessibleTabs';
import { Bone, ComposerSkeleton, ConversationSkeleton, Skeleton } from './Skeleton';
import { DecisionSlot, OverviewSection } from './TaskOverview';

const TABS = [['overview', 'Overview'], ['agent', 'Agent'], ['review', 'Review'], ['preview', 'Preview']] as const;

/** The Overview while the task is read: its two columns, the step it needs, its request and its record. */
export function OverviewSkeleton() {
  return (
    <div className="tm-overview" aria-hidden="true">
      <div className="tm-overview__main">
        <div className="tm-workpanels">
          <DecisionSlot>
            <div className="tm-slot__head">
              <h3 className="tm-slot__headline"><Bone size="medium" /></h3>
              <p className="tm-slot__detail"><Bone size="long" /></p>
            </div>
            <div className="tm-slot__footer"><div className="tm-slot__actions"><span className="outline-button"><Bone size="short" /></span></div></div>
          </DecisionSlot>
          <OverviewSection title="Request"><p className="tm-orequest__prompt"><Bone /><Bone /><Bone size="medium" /></p></OverviewSection>
        </div>
      </div>
      <div className="tm-overview__side">
        <OverviewSection title="Details" inset>
          <dl className="tm-props">
            {(['medium', 'long', 'medium', 'short'] as const).map((size, index) => (
              <div key={index} className="tm-props__row"><dt><Bone size="short" /></dt><dd><Bone size={size} /></dd></div>
            ))}
          </dl>
        </OverviewSection>
      </div>
    </div>
  );
}

/** The Agent tab while the task is read: its conversation and its composer, in the session's own columns. */
function AgentSkeleton() {
  return (
    <section className="tm-agent-session" aria-hidden="true">
      <div className="tm-conversation tm-agent-session__conversation">
        <div className="tm-conversation__viewport"><div className="tm-conversation__content">
          <div className="tm-agent-session__column"><ConversationSkeleton /></div>
        </div></div>
      </div>
      <div className="tm-agent-session__dock"><div className="tm-agent-session__footer"><ComposerSkeleton /></div></div>
    </section>
  );
}

/**
 * A task's page while its task is read for the first time (DESIGN.md §6.6): its head, its tabs and
 * the tab it opens on, in the page's own layout. A title already known from the list stands in its place.
 */
export function TaskPageSkeleton({ tab = 'overview', title }: {
  /** The tab the page opens on (`DetailTab`). */
  tab?: string | undefined;
  title?: string | undefined;
}) {
  const reading = tab === 'overview' || tab === 'debug';
  return (
    <main className={`tm-detail tm-detail--${tab}`} aria-busy="true" aria-label="Loading task">
      <Skeleton>
        <div className="tm-detail__chrome">
          {reading ? (
            <div className="tm-detail__masthead">
              <div className="tm-detail__row">{title ? <h1 className="tm-detail__title">{title}</h1>
                : <div className="tm-detail__title"><Bone size="long" /></div>}</div>
              <div className="tm-detail__context" aria-hidden="true"><div className="tm-lifecycle"><Bone size="long" /></div></div>
            </div>
          ) : null}
          {/* The tabs every task has, as they are, waiting for the task; Debug only while it is the one open. */}
          <div className="tm-detail__nav" inert>
            <div className="tm-tabs" role="tablist" aria-label="Task sections">
              {[...TABS, ...(tab === 'debug' ? [['debug', 'Debug'] as const] : [])].map(([key, label]) => (
                <AccessibleTab key={key} id={`task-detail-tab-${key}`} panelId="task-detail-panel" label={label} selected={tab === key} onSelect={() => undefined} />
              ))}
            </div>
          </div>
        </div>
        <div className={`tm-detail__body${reading ? '' : ' tm-detail__body--pane'}`}>
          {reading ? <OverviewSkeleton /> : tab === 'agent' ? <AgentSkeleton /> : null}
        </div>
      </Skeleton>
    </main>
  );
}
